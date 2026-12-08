/**
 * Live view for the VanBot MCP server (packages/server/src/mcp): shows the
 * picture Claude paints through the MCP tools. Listens to /mcp-live/events and
 * animates each `paint` call with the brush engine at the chosen draw speed.
 */
import { createBrushRenderer, fillBackground, pathLength, type SanitizedStroke } from "@vanbot/shared";
import { browserCanvasFactory, downloadBlob, get2d } from "./canvas.js";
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
const settingsEl = $<HTMLDivElement>("settings").querySelector<HTMLSpanElement>(".settings-text")!;
const messagesEl = $<HTMLDivElement>("messages");
const speedSelect = $<HTMLSelectElement>("speed");
const renderer = createBrushRenderer(browserCanvasFactory);
const SPEED_KEY = "vanbot.live.speed";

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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const before = document.createElement("canvas");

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

async function animateCall(call: PaintCall, gen: number) {
  if (gen !== generation) return;
  renderer.dry(); // one call = one step: earlier paint has dried
  let i = 0;
  for (const stroke of call.strokes) {
    if (gen !== generation) return;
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
  if (!info) return;
  if (canvas.width !== info.width || canvas.height !== info.height) {
    canvas.width = info.width;
    canvas.height = info.height;
    document.documentElement.style.setProperty("--canvas-aspect", String(info.width / info.height));
  }
  renderer.dry();
  fillBackground(ctx, info.background);
  for (const call of all) {
    renderer.dry();
    renderer.renderStrokes(ctx, call.strokes);
  }
}

function showInfo() {
  if (!info) return;
  settingsEl.textContent = `${info.styleName} · ${info.medium}${info.paper && info.medium !== "digital" ? ` · ${info.paper} paper` : ""}`;
}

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
    meta.textContent = `${group.length} step${group.length === 1 ? "" : "s"} · ${n} strokes`;
    msg.append(meta);
    messagesEl.append(msg);
    const plans = group.filter((k) => k.plan);
    if (plans.length) {
      const notes = document.createElement("details");
      notes.className = "notes";
      notes.open = idx === Math.max(...groups.keys());
      const summary = document.createElement("summary");
      summary.textContent = "Painter's notes";
      notes.append(summary);
      group.forEach((k, i) => {
        if (!k.plan) return;
        const p = document.createElement("p");
        const step = document.createElement("span");
        step.className = "step";
        step.textContent = `Step ${i + 1}`;
        p.append(step, k.plan);
        notes.append(p);
      });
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
    calls = [...e.calls];
    redraw(calls);
  } else if (e.type === "call") {
    calls.push(e.call);
    const gen = generation;
    queue = queue.then(() => animateCall(e.call, gen));
  }
  showInfo();
  showNotes();
  statusEl.classList.remove("error");
  statusEl.textContent = `${info.calls} paint call${info.calls === 1 ? "" : "s"} · ${info.strokes} strokes on the canvas`;
}

function connect() {
  const source = new EventSource("/mcp-live/events");
  source.onmessage = (m) => handle(JSON.parse(m.data) as StudioEvent);
  source.onerror = () => {
    statusEl.classList.add("error");
    statusEl.textContent = "Not connected to the VanBot MCP server. Is it running in your Claude app? Retrying…";
  };
}

$<HTMLButtonElement>("download").addEventListener("click", () => {
  canvas.toBlob((blob) => blob && downloadBlob(blob, `vanbot-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.png`), "image/png");
});

connect();
