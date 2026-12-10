/**
 * Live view for the VanBot MCP server (packages/server/src/mcp): shows the
 * picture Claude paints through the MCP tools. Listens to /mcp-live/events and
 * animates each `paint` call with the brush engine at the chosen draw speed.
 */
import { createBrushRenderer, fillBackground, finishPainting, isMedium, isPaper, pathLength, type SanitizedStroke } from "@vanbot/shared";
import { browserCanvasFactory, downloadBlob, get2d } from "./canvas.js";
import { initNotesView, renderTimeline, techToggle } from "./notes-view.js";
import { DEFAULT_DRAW_SPEED, DRAW_SPEEDS, findDrawSpeed, strokeDuration } from "./speed.js";

interface PaintCall {
  plan?: string;
  strokes: SanitizedStroke[];
  instruction: number;
}
interface StudioInfo {
  width: number;
  height: number;
  background: string;
  styleName: string;
  medium: string;
  paper?: string;
  instructions: string[];
  step: number;
  maxSteps: number;
  finished: boolean;
  since: number;
  calls: number;
  strokes: number;
}
type StudioEvent =
  | { type: "reset"; info: StudioInfo; calls: PaintCall[] }
  | { type: "call"; info: StudioInfo; call: PaintCall }
  | { type: "info"; info: StudioInfo };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("canvas");
const ctx = get2d(canvas);
const statusEl = $<HTMLDivElement>("status");
const phaseEl = $<HTMLDivElement>("phase");
const settingsEl = $<HTMLDivElement>("settings").querySelector<HTMLSpanElement>(".settings-text")!;
const messagesEl = $<HTMLDivElement>("messages");
const speedSelect = $<HTMLSelectElement>("speed");
const renderer = createBrushRenderer(browserCanvasFactory);
const SPEED_KEY = "vanbot.live.speed";
const finishedCanvas = $<HTMLCanvasElement>("finished");
const finishToggle = $<HTMLInputElement>("finish");
const FINISH_KEY = "vanbot.live.finish";

// The live view only animates: no step-by-step speed (there is no Next button).
for (const s of DRAW_SPEEDS.filter((s) => !s.manual)) speedSelect.add(new Option(s.name, s.id));
speedSelect.value = findDrawSpeed(localStorage.getItem(SPEED_KEY))?.id ?? "normal";
speedSelect.addEventListener("change", () => localStorage.setItem(SPEED_KEY, speedSelect.value));
const drawSpeed = () => findDrawSpeed(speedSelect.value) ?? findDrawSpeed(DEFAULT_DRAW_SPEED)!;

let info: StudioInfo | undefined;
/** Paint calls on the canvas. */
let calls: PaintCall[] = [];
/** Bumped on every reset: animations of an older generation stop. */
let generation = 0;
/** Calls waiting to be animated, in order. */
let queue: Promise<void> = Promise.resolve();
/** Paint calls received but not yet fully drawn (the one drawing included). */
let pending = 0;
/** The call being drawn: its step and how many of its strokes are on the canvas. */
let drawing: { step: number; done: number; total: number } | undefined;
let connected = false;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const before = document.createElement("canvas");

/** The finished look on the overlay no longer matches the canvas. */
let finishStale = true;
let finishTimer: ReturnType<typeof setTimeout> | undefined;

/** Paint the finished look (see finish.ts) of the canvas onto the overlay canvas. */
function renderFinished() {
  if (!info) return;
  if (finishedCanvas.width !== canvas.width || finishedCanvas.height !== canvas.height) {
    finishedCanvas.width = canvas.width;
    finishedCanvas.height = canvas.height;
  }
  finishPainting(ctx, get2d(finishedCanvas), renderer.surface(ctx), {
    medium: isMedium(info.medium) ? info.medium : "digital",
    paper: isPaper(info.paper) ? info.paper : "smooth",
  });
  finishStale = false;
}

/** Show the finished look while nothing is being drawn, the plain canvas while strokes appear. */
function updateFinish() {
  clearTimeout(finishTimer);
  if (!finishToggle.checked || !info || pending > 0) {
    finishedCanvas.hidden = true;
    return;
  }
  if (!finishStale) {
    finishedCanvas.hidden = false;
    return;
  }
  // After the page has updated (it takes a few hundred ms on a big canvas).
  finishTimer = setTimeout(() => {
    renderFinished();
    finishedCanvas.hidden = false;
  }, 30);
}

// On unless the person turned it off.
finishToggle.checked = localStorage.getItem(FINISH_KEY) !== "0";
finishToggle.addEventListener("change", () => {
  localStorage.setItem(FINISH_KEY, finishToggle.checked ? "1" : "0");
  updateFinish();
});

/** Draw one stroke gradually along its path; false if a reset interrupted it. */
async function drawGradually(stroke: SanitizedStroke, ms: number, gen: number): Promise<boolean> {
  before.width = canvas.width;
  before.height = canvas.height;
  get2d(before).drawImage(canvas, 0, 0);
  const start = performance.now();
  for (;;) {
    if (!document.hidden) await nextFrame();
    if (gen !== generation) return false;
    const t = document.hidden ? 1 : Math.min(1, (performance.now() - start) / ms);
    ctx.save();
    ctx.globalCompositeOperation = "copy";
    ctx.drawImage(before, 0, 0);
    ctx.restore();
    renderer.renderStroke(ctx, stroke, t);
    if (t >= 1) return true;
  }
}

/** The step number of a call within its instruction (1-based). */
function stepOf(call: PaintCall): number {
  return calls.filter((k) => k.instruction === call.instruction).indexOf(call) + 1;
}

async function animateCall(call: PaintCall, gen: number) {
  if (gen !== generation) return;
  drawing = { step: stepOf(call), done: 0, total: call.strokes.length };
  showPhase();
  try {
    await drawCall(call, gen);
  } finally {
    if (gen === generation) {
      pending = Math.max(0, pending - 1);
      drawing = undefined;
      showPhase();
      updateFinish();
    }
  }
}

async function drawCall(call: PaintCall, gen: number) {
  renderer.dry(); // one call = one step: earlier paint has dried
  let i = 0;
  for (const stroke of call.strokes) {
    if (gen !== generation) return;
    if (drawing) {
      drawing.done = i;
      showPhase();
    }
    const speed = drawSpeed();
    const ms = strokeDuration(speed, pathLength(stroke));
    if (ms > 0) {
      if (!(await drawGradually(stroke, ms, gen))) return;
    } else {
      renderer.renderStroke(ctx, stroke);
    }
    i++;
    const pause = speed.pauseMs ?? 25;
    if (pause > 0) await sleep(pause);
    else if (i % 20 === 0) await sleep(0);
  }
}

/** Repaint the whole picture at once (on connect, new picture, undo). */
function redraw(all: PaintCall[]) {
  generation++;
  queue = Promise.resolve();
  pending = 0;
  drawing = undefined;
  if (!info) return;
  if (canvas.width !== info.width || canvas.height !== info.height) {
    canvas.width = info.width;
    canvas.height = info.height;
    document.documentElement.style.setProperty("--canvas-aspect", String(info.width / info.height));
  }
  renderer.dry();
  fillBackground(ctx, info.background);
  renderer.setSurface(ctx, null);
  finishStale = true;
  for (const call of all) {
    renderer.dry();
    renderer.renderStrokes(ctx, call.strokes);
  }
}

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/**
 * What is happening now: drawing a step, Claude working on the next step
 * (with how long it has been thinking), finished, or waiting for an instruction.
 */
function showPhase() {
  let kind: "idle" | "working" | "drawing" | "finished";
  let label: string;
  let detail = "";
  if (drawing) {
    kind = "drawing";
    label = `Drawing step ${drawing.step}`;
    detail = `${drawing.done}/${drawing.total} strokes${pending > 1 ? ` · ${pending - 1} more queued` : ""}`;
  } else if (!info || info.instructions.length === 0) {
    kind = "idle";
    label = connected ? "Waiting for an instruction in your Claude chat" : "Connecting…";
  } else if (info.finished) {
    kind = "finished";
    label = "Finished · waiting for your next instruction";
  } else {
    kind = "working";
    // maxSteps/since are missing from an MCP server started before they existed.
    const max = info.maxSteps ?? 5;
    label = `Claude is preparing step ${Math.min(info.step, max)} of up to ${max}…`;
    detail = info.since ? clock(Date.now() - info.since) : "";
  }
  phaseEl.className = `phase ${kind}`;
  const text = document.createElement("span");
  text.textContent = label;
  const extra = document.createElement("span");
  extra.className = "phase-detail";
  extra.textContent = detail;
  phaseEl.replaceChildren(text, extra);
  document.title = `${kind === "finished" ? "✓ " : kind === "idle" ? "" : "● "}VanBot live`;
}
// Keep the "thinking for" clock running.
setInterval(() => {
  if (!drawing && info && !info.finished && info.instructions.length) showPhase();
}, 1000);

function showInfo() {
  if (!info) return;
  settingsEl.textContent = `${info.styleName} · ${info.medium}${info.paper && info.medium !== "digital" ? ` · ${info.paper} paper` : ""}`;
}

/** Open/closed state of the steps in each instruction's notes (by instruction index), across re-renders. */
const notesOpen = new Map<number, Map<string, boolean>>();

/** The painter's notes: each instruction with the plan of every step, newest last. */
function showNotes() {
  messagesEl.replaceChildren();
  const groups = new Map<number, PaintCall[]>();
  for (const call of calls) {
    if (!groups.has(call.instruction)) groups.set(call.instruction, []);
    groups.get(call.instruction)!.push(call);
  }
  for (const [idx, group] of groups) {
    const msg = document.createElement("div");
    msg.className = "message";
    msg.textContent = info?.instructions[idx] ?? "(no instruction)";
    const meta = document.createElement("span");
    meta.className = "meta";
    const n = group.reduce((a, k) => a + k.strokes.length, 0);
    const state = idx === (info?.instructions.length ?? 0) - 1 ? (info?.finished ? " · finished" : " · in progress") : "";
    meta.textContent = `${group.length} step${group.length === 1 ? "" : "s"} · ${n} strokes${state}`;
    msg.append(meta);
    messagesEl.append(msg);
    const plans = group.filter((k) => k.plan);
    if (plans.length) {
      const notes = document.createElement("details");
      notes.className = "notes";
      notes.open = idx === Math.max(...groups.keys());
      const summary = document.createElement("summary");
      const title = document.createElement("span");
      title.textContent = "Painter's notes";
      summary.append(title, techToggle());
      notes.append(summary);
      let open = notesOpen.get(idx);
      if (!open) notesOpen.set(idx, (open = new Map()));
      const latest = idx === Math.max(...groups.keys());
      const entries = group.flatMap((k, i) =>
        k.plan
          ? [{ key: `s${i + 1}`, label: `Step ${i + 1}`, text: k.plan, fallback: "plan" as const, state: "done" as const, open: latest && i === group.length - 1 }]
          : [],
      );
      notes.append(renderTimeline(entries, open));
      messagesEl.append(notes);
    }
  }
  // The current instruction before its first paint call.
  const current = (info?.instructions.length ?? 0) - 1;
  if (current >= 0 && !groups.has(current)) {
    const msg = document.createElement("div");
    msg.className = "message";
    msg.textContent = info!.instructions[current];
    const meta = document.createElement("span");
    meta.className = "meta";
    meta.textContent = "starting…";
    msg.append(meta);
    messagesEl.append(msg);
  } else if (calls.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "Waiting for Claude to paint…";
    messagesEl.append(empty);
  }
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function handle(e: StudioEvent) {
  info = e.info;
  if (e.type === "reset") {
    notesOpen.clear();
    calls = [...e.calls];
    redraw(calls);
  } else if (e.type === "call") {
    calls.push(e.call);
    pending++;
    finishStale = true;
    const gen = generation;
    queue = queue.then(() => animateCall(e.call, gen));
  }
  showInfo();
  showNotes();
  showPhase();
  updateFinish();
  statusEl.classList.remove("error");
  statusEl.textContent = `${info.calls} paint call${info.calls === 1 ? "" : "s"} · ${info.strokes} strokes on the canvas`;
}

function connect() {
  const source = new EventSource("/mcp-live/events");
  source.onopen = () => {
    connected = true;
    showPhase();
  };
  source.onmessage = (m) => handle(JSON.parse(m.data) as StudioEvent);
  source.onerror = () => {
    connected = false;
    statusEl.classList.add("error");
    statusEl.textContent = "Not connected to the VanBot MCP server. Is it running in your Claude app? Retrying…";
  };
}

$<HTMLButtonElement>("download").addEventListener("click", () => {
  if (finishToggle.checked && finishStale) renderFinished();
  const picture = finishToggle.checked ? finishedCanvas : canvas;
  picture.toBlob((blob) => blob && downloadBlob(blob, `vanbot-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.png`), "image/png");
});

initNotesView();
showPhase();
connect();
