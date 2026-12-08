import {
  createBrushRenderer,
  pathLength,
  fillBackground,
  findStyle,
  isMedium,
  isPaper,
  MEDIA,
  MEDIUM_PARAMS,
  PAPER_PARAMS,
  PAPERS,
  paintingMaterials,
  sanitizeStrokes,
  STYLES,
  type PaintEvent,
  type PaintRequest,
  type PublicConfig,
  type SanitizedStroke,
  type StepTurn,
} from "@vanbot/shared";
import { showArtistInfo } from "./artist-info.js";
import { browserCanvasFactory, canvasToBase64Png, downloadBlob, get2d } from "./canvas.js";
import { DEFAULT_CONFIG } from "./config.js";
import { DEFAULT_DRAW_SPEED, DRAW_SPEEDS, findDrawSpeed, strokeDuration, type DrawSpeed } from "./speed.js";
import { parseStrokeFile, type InstructionRecord, type StrokeLogFile } from "./stroke-file.js";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("canvas");
const ctx = get2d(canvas);
const messagesEl = $<HTMLDivElement>("messages");
const statusEl = $<HTMLDivElement>("status");
const input = $<HTMLTextAreaElement>("instruction");
const composer = $<HTMLFormElement>("composer");
const passwordForm = $<HTMLFormElement>("passwordForm");
const passwordInput = $<HTMLInputElement>("password");
const buttons = {
  send: $<HTMLButtonElement>("send"),
  stop: $<HTMLButtonElement>("stop"),
  undo: $<HTMLButtonElement>("undo"),
  clear: $<HTMLButtonElement>("clear"),
  export: $<HTMLButtonElement>("export"),
  save: $<HTMLButtonElement>("save"),
  load: $<HTMLButtonElement>("load"),
  replay: $<HTMLButtonElement>("replay"),
  next: $<HTMLButtonElement>("next"),
  newPicture: $<HTMLButtonElement>("newPicture"),
  repaint: $<HTMLButtonElement>("repaint"),
};
const modeHint = $<HTMLParagraphElement>("modeHint");
const changeNote = $<HTMLParagraphElement>("changeNote");
const loadFile = $<HTMLInputElement>("loadFile");
const styleSelect = $<HTMLSelectElement>("style");
const styleHint = $<HTMLParagraphElement>("styleHint");
const speedSelect = $<HTMLSelectElement>("speed");
const mediumSelect = $<HTMLSelectElement>("medium");
const paperSelect = $<HTMLSelectElement>("paper");

const MAX_UNDO = 30;
/**
 * Most bytes of earlier canvas images and replies to send back per step; past
 * it a step starts a fresh conversation (the API takes requests up to 32 MB).
 */
const MAX_TRANSCRIPT_BYTES = 20 * 1024 * 1024;
const PASSWORD_KEY = "vanbot.password";
const STYLE_KEY = "vanbot.style";
const MEDIUM_KEY = "vanbot.medium";
const PAPER_KEY = "vanbot.paper";
const SPEED_KEY = "vanbot.drawSpeed";

/** Thrown for HTTP errors from our API. */
class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

// ---- state (the client holds all state; the server is stateless) ----
let config: PublicConfig = DEFAULT_CONFIG;
let history: InstructionRecord[] = [];
/** Background the history's strokes are painted on (for Replay). */
let background = DEFAULT_CONFIG.backgroundColor;
/** Each undo entry restores the canvas and the history as they were before. */
const undoStack: { image: ImageData; history: InstructionRecord[]; background: string }[] = [];
let busy = false;
let abort: AbortController | null = null;
const renderer = createBrushRenderer(browserCanvasFactory);

// ---- UI helpers ----
function setStatus(text: string, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle("error", isError);
}

function updateButtons() {
  buttons.send.disabled = busy;
  input.disabled = busy;
  buttons.stop.disabled = !busy;
  buttons.undo.disabled = busy || undoStack.length === 0;
  buttons.clear.disabled = busy;
  buttons.load.disabled = busy;
  buttons.save.disabled = busy || history.length === 0;
  buttons.replay.disabled = busy || history.length === 0;
  styleSelect.disabled = busy;
  mediumSelect.disabled = busy;
  paperSelect.disabled = busy;
  buttons.next.hidden = !drawSpeed().manual;
  buttons.next.disabled = !waitingForNext;
  buttons.next.classList.toggle("waiting", waitingForNext);

  // Once there is a picture, the main button edits it and New picture starts over.
  const hasPicture = history.length > 0;
  buttons.send.textContent = hasPicture ? "Edit" : "Paint";
  buttons.send.title = hasPicture ? "Change the current picture (Enter)" : "Paint a picture (Enter)";
  buttons.newPicture.hidden = !hasPicture;
  buttons.newPicture.disabled = busy;
  buttons.repaint.disabled = busy || !history.some((r) => r.instruction);
  input.placeholder = hasPicture ? "e.g. add a boat, make it night" : "e.g. paint a sunset over the sea";
  modeHint.textContent = hasPicture
    ? "Edit changes the current picture. New picture starts again on a blank canvas."
    : "Tell the painter what to paint.";
  updateChangeNote();
}

/** The artist, medium and paper chosen now, e.g. "Impressionist, oil, rough paper". */
function describeSettings() {
  const parts = [findStyle(styleSelect.value)?.name ?? styleSelect.value];
  if (mediumSelect.value) parts.push(mediumSelect.value);
  if (paperSelect.value) parts.push(`${paperSelect.value} paper`);
  return parts.join(", ");
}

/**
 * When the artist, medium or paper differ from the last instruction's, explain
 * that an edit only paints the new strokes that way.
 */
function updateChangeNote() {
  const last = history.at(-1);
  const changed: string[] = [];
  // Records from old stroke files may not know their settings: compare only what is known.
  if (last?.style !== undefined && last.style !== styleSelect.value) {
    changed.push(`the artist ${findStyle(styleSelect.value)?.name ?? styleSelect.value}`);
  }
  if (last?.medium !== undefined && last.medium !== mediumSelect.value) {
    changed.push(mediumSelect.value ? `${mediumSelect.value} paint` : "the artist's own medium");
  }
  if (last?.paper !== undefined && last.paper !== paperSelect.value) {
    changed.push(paperSelect.value ? `${paperSelect.value} paper` : "the artist's own paper");
  }
  changeNote.hidden = busy || changed.length === 0;
  changeNote.textContent =
    `Edit paints only the new strokes with ${changed.join(" and ")}. What is already painted stays as it is ` +
    "unless you ask to repaint it. To redo the whole picture this way, use Repaint in this style.";
}

/** Open/closed state of each instruction's notes the person toggled; untoggled, only the latest is open. */
const notesOpen = new WeakMap<InstructionRecord, boolean>();

/** Claude's plan and review for each step of one instruction, collapsible. */
function renderNotes(rec: InstructionRecord, latest: boolean): HTMLElement {
  const plans = rec.plans ?? [];
  const details = document.createElement("details");
  details.className = "notes";
  details.open = notesOpen.get(rec) ?? latest;
  details.addEventListener("toggle", () => notesOpen.set(rec, details.open));
  const summary = document.createElement("summary");
  summary.textContent = `Painter's notes${plans.length > 1 ? ` · ${plans.length} steps` : ""}`;
  details.append(summary);
  const multi = rec.steps.length > 1 || plans.some((p) => p.step > 1);
  for (const p of plans) {
    const para = document.createElement("p");
    if (multi) {
      const label = document.createElement("span");
      label.className = "step";
      label.textContent = p.step === 1 ? "Plan" : `Step ${p.step} · review`;
      para.append(label);
    }
    para.append(p.text);
    details.append(para);
  }
  return details;
}

function renderMessages() {
  messagesEl.replaceChildren();
  if (history.length === 0) {
    const p = document.createElement("p");
    p.className = "empty";
    p.textContent = "No instructions yet.";
    messagesEl.append(p);
    return;
  }
  for (const rec of history) {
    const div = document.createElement("div");
    div.className = "message";
    div.textContent = rec.instruction || "(loaded strokes)";
    const n = rec.steps.reduce((a, s) => a + s.length, 0);
    const meta = document.createElement("span");
    meta.className = "meta";
    const styleName = rec.style && rec.style !== "classic" ? ` · ${findStyle(rec.style)?.name ?? rec.style}` : "";
    meta.textContent = `${n} stroke${n === 1 ? "" : "s"}${rec.steps.length > 1 ? ` · ${rec.steps.length} steps` : ""}${styleName}`;
    div.append(meta);
    messagesEl.append(div);
    if (rec.plans?.length) messagesEl.append(renderNotes(rec, rec === history.at(-1)));
  }
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function pushUndo() {
  undoStack.push({ image: ctx.getImageData(0, 0, canvas.width, canvas.height), history: [...history], background });
  if (undoStack.length > MAX_UNDO) undoStack.shift();
}

function clearCanvas() {
  renderer.dry();
  background = config.backgroundColor;
  fillBackground(ctx, background);
}

// ---- draw speed and stroke animation ----
function drawSpeed(): DrawSpeed {
  return findDrawSpeed(speedSelect.value) ?? findDrawSpeed(DEFAULT_DRAW_SPEED)!;
}

/** Waits that end early when the speed changes, Next is pressed or the signal aborts. */
const wakers = new Set<() => void>();
function wakeAll() {
  for (const wake of [...wakers]) wake();
}
/** Bumped on every speed change, so a stroke being drawn can finish at once. */
let speedVersion = 0;
let waitingForNext = false;

/** Wait `ms` milliseconds, or until woken if `ms` is null. */
function wait(ms: number | null, signal: AbortSignal | null): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      wakers.delete(done);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = ms === null ? undefined : setTimeout(done, ms);
    wakers.add(done);
    signal?.addEventListener("abort", done, { once: true });
  });
}

async function waitForNext(signal: AbortSignal | null) {
  waitingForNext = true;
  updateButtons();
  // Wake-ups other than Next (speed change, abort) also end the wait.
  await wait(null, signal);
  waitingForNext = false;
  updateButtons();
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

/** Canvas copy used to redraw a stroke in progress each frame. */
let beforeStroke: HTMLCanvasElement | null = null;

/**
 * Draw a stroke gradually along its path over `ms` milliseconds.
 * Returns false (with the stroke removed again) if the signal aborts.
 */
async function drawGradually(stroke: SanitizedStroke, ms: number, signal: AbortSignal | null): Promise<boolean> {
  if (!beforeStroke || beforeStroke.width !== canvas.width || beforeStroke.height !== canvas.height) {
    beforeStroke = document.createElement("canvas");
    beforeStroke.width = canvas.width;
    beforeStroke.height = canvas.height;
  }
  const saved = get2d(beforeStroke);
  saved.globalCompositeOperation = "copy";
  saved.drawImage(canvas, 0, 0);
  const restore = () => {
    ctx.save();
    ctx.globalCompositeOperation = "copy";
    ctx.drawImage(beforeStroke!, 0, 0);
    ctx.restore();
  };
  const version = speedVersion;
  const start = performance.now();
  for (;;) {
    // Background tabs get no animation frames: finish the stroke right away.
    if (!document.hidden) await nextFrame();
    if (signal?.aborted) {
      restore();
      return false;
    }
    const t = version !== speedVersion || document.hidden ? 1 : Math.min(1, (performance.now() - start) / ms);
    restore();
    renderer.renderStroke(ctx, stroke, t);
    if (t >= 1) return true;
  }
}

/**
 * Animate strokes one at a time at the chosen draw speed. The source may still
 * be filling (strokes streaming in from Claude): the loop waits for the next
 * one. Stops early if the signal aborts; a stroke interrupted halfway is
 * removed again. Returns the number of strokes painted completely.
 */
async function animateStrokes(
  strokes: Iterable<SanitizedStroke> | AsyncIterable<SanitizedStroke>,
  signal: AbortSignal | null,
  onStroke?: (n: number, stroke: SanitizedStroke) => void,
) {
  // One call = one step: paint from earlier steps has dried (wet-in-wet only within a step).
  renderer.dry();
  let i = 0;
  for await (const stroke of strokes) {
    if (signal?.aborted) return i;
    let speed = drawSpeed();
    if (speed.manual) {
      await waitForNext(signal);
      if (signal?.aborted) return i;
      speed = drawSpeed(); // the speed may have changed while waiting
    }
    const ms = strokeDuration(speed, pathLength(stroke));
    if (ms > 0) {
      if (!(await drawGradually(stroke, ms, signal))) return i;
    } else {
      renderer.renderStroke(ctx, stroke);
    }
    i++;
    onStroke?.(i, stroke);
    const pause = speed.pauseMs ?? config.animationMsPerStroke;
    if (pause > 0) await wait(pause, signal);
    else if (i % 20 === 0) await wait(0, signal); // keep the page responsive
  }
  return i;
}

/**
 * Strokes that arrive from the server while earlier ones are still being
 * drawn. Iterating it yields each stroke once and ends after `close()`.
 */
class StrokeQueue implements AsyncIterable<SanitizedStroke> {
  private items: SanitizedStroke[] = [];
  private closed = false;
  private wake: (() => void) | null = null;

  push(stroke: SanitizedStroke) {
    this.items.push(stroke);
    this.wake?.();
  }

  close() {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator]() {
    for (;;) {
      const next = this.items.shift();
      if (next) {
        yield next;
        continue;
      }
      if (this.closed) return;
      await new Promise<void>((resolve) => (this.wake = resolve));
      this.wake = null;
    }
  }
}

// ---- API ----
function headers(): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json" };
  const pw = sessionStorage.getItem(PASSWORD_KEY);
  if (pw) h["x-app-password"] = pw;
  return h;
}

/** Fetch from our API; throws ApiError for HTTP errors. */
async function request(path: string, init: RequestInit = {}): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path, { ...init, headers: { ...headers(), ...(init.headers as object) } });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new ApiError("Network error: cannot reach the server.", 0);
  }
  if (!res.ok) {
    let msg = res.statusText;
    try {
      msg = ((await res.json()) as { error?: string }).error ?? msg;
    } catch {
      /* not JSON */
    }
    if (res.status === 401) showPasswordForm();
    throw new ApiError(`Error ${res.status}: ${msg}`, res.status);
  }
  return res;
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  return (await (await request(path, init)).json()) as T;
}

type PaintEnd = Extract<PaintEvent, { type: "end" }>;

/**
 * One paint step: POST /api/paint and read its newline-delimited JSON events.
 * Calls `onStroke` for each stroke and `onPlan` for Claude's plan as they
 * arrive; resolves with the end event.
 */
async function paintStep(
  body: PaintRequest,
  signal: AbortSignal,
  onStroke: (stroke: unknown) => void,
  onPlan: (plan: string) => void,
): Promise<PaintEnd> {
  const res = await request("/api/paint", { method: "POST", body: JSON.stringify(body), signal });
  if (!res.body) throw new ApiError("The server sent no response body.", 0);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = "";
  try {
    for (;;) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch (err) {
        if ((err as Error).name === "AbortError" || signal.aborted) throw err;
        throw new ApiError("Network error: the connection to the server was lost.", 0);
      }
      if (chunk.done) break;
      buffered += chunk.value;
      let nl;
      while ((nl = buffered.indexOf("\n")) >= 0) {
        const line = buffered.slice(0, nl).trim();
        buffered = buffered.slice(nl + 1);
        if (!line) continue;
        const ev = JSON.parse(line) as PaintEvent;
        if (ev.type === "stroke") onStroke(ev.stroke);
        else if (ev.type === "plan") onPlan(ev.plan);
        else if (ev.type === "end") return ev;
        else if (ev.type === "error") throw new ApiError(`Error ${ev.status}: ${ev.error}`, ev.status);
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  throw new ApiError("The server ended the response before the step was finished.", 0);
}

function showPasswordForm() {
  passwordForm.hidden = false;
  passwordInput.focus();
}

// ---- the step loop ----
interface RunResult {
  total: number;
  usageIn: number;
  usageOut: number;
  steps: number;
  error: string | null;
  stopped: boolean;
}

/**
 * Paint one instruction onto the current canvas with the artist, medium and
 * paper chosen now: appends its record to the history and runs its steps.
 * `label` prefixes the status line. The caller handles busy, undo and status.
 */
async function runInstruction(instruction: string, signal: AbortSignal, label = ""): Promise<RunResult> {
  const previousInstructions = history.map((r) => r.instruction).filter(Boolean);
  const style = styleSelect.value;
  const medium = mediumSelect.value;
  const paper = paperSelect.value;
  const record: InstructionRecord = { instruction, style, medium, paper, steps: [] };
  history.push(record);
  renderMessages();

  const maxSteps = config.maxStepsPerInstruction;
  let total = 0;
  let usageIn = 0;
  let usageOut = 0;
  let error: string | null = null;
  let stopped = false;
  // The steps of this instruction so far, sent back so each step sees its
  // earlier plans and strokes (see StepTurn). Only ever appended to.
  let transcript: StepTurn[] = [];
  let transcriptBytes = 0;

  try {
    for (let step = 1; step <= maxSteps; step++) {
      setStatus(`${label}Painting… step ${step}/${maxSteps} · ${total} strokes`);
      const image = canvasToBase64Png(canvas, config.gridOverlay);
      if (transcriptBytes + image.length > MAX_TRANSCRIPT_BYTES) {
        // Too big to send again: continue in a fresh conversation.
        transcript = [];
        transcriptBytes = 0;
      }
      const body: PaintRequest = {
        instruction,
        previousInstructions,
        image,
        step,
        totalStrokesSoFar: total,
        transcript,
        style,
        medium: medium || undefined,
        paper: paper || undefined,
      };

      // Strokes are drawn while Claude is still writing the next ones.
      const queue = new StrokeQueue();
      let received = 0;
      const response = paintStep(body, signal, (raw) => {
        // The server already sanitized; sanitize again so the client never trusts input blindly.
        const [stroke] = sanitizeStrokes([raw], { canvasWidth: config.canvasWidth, canvasHeight: config.canvasHeight }).strokes;
        if (!stroke || received >= config.maxStrokesPerStep) return;
        received++;
        queue.push(stroke);
      }, (plan) => {
        (record.plans ??= []).push({ step, text: plan });
        renderMessages();
      }).finally(() => queue.close());
      const stepStrokes: SanitizedStroke[] = [];
      record.steps.push(stepStrokes);
      const drawing = animateStrokes(queue, signal, (n, stroke) => {
        stepStrokes.push(stroke);
        setStatus(`${label}Painting… step ${step}/${maxSteps} · ${total + n} strokes`);
      });
      const [drawn, answered] = await Promise.allSettled([drawing, response]);
      total += stepStrokes.length;
      if (answered.status === "rejected" && stepStrokes.length === 0) record.steps.pop(); // nothing painted in this step
      renderMessages();
      if (drawn.status === "rejected") throw drawn.reason;
      if (answered.status === "rejected") throw answered.reason;
      if (signal.aborted) {
        stopped = true;
        break;
      }
      const end = answered.value;
      usageIn += end.usage.input;
      usageOut += end.usage.output;
      if (end.done) break;
      if (end.turn) {
        transcript = [...transcript, { image, assistant: end.turn.assistant, strokes: stepStrokes.length, cutOff: end.turn.cutOff }];
        transcriptBytes += image.length + JSON.stringify(end.turn.assistant).length;
      } else {
        transcript = [];
        transcriptBytes = 0;
      }
    }
  } catch (err) {
    if ((err as Error).name === "AbortError" || signal.aborted) stopped = true;
    else error = (err as Error).message;
  }
  // Nothing was painted: drop the instruction again.
  if (total === 0 && (error || stopped)) history.pop();
  return { total, usageIn, usageOut, steps: record.steps.length, error, stopped };
}

function tokensText(r: { usageIn: number; usageOut: number }) {
  return r.usageIn || r.usageOut ? ` · tokens in ${r.usageIn} / out ${r.usageOut}` : "";
}

/**
 * Paint an instruction: as an edit of the current picture, or with `fresh`
 * as a new picture on a blank canvas (one undo entry brings the old one back).
 */
async function paintInstruction(instruction: string, fresh = false) {
  if (busy) return;
  busy = true;
  abort = new AbortController();
  const signal = abort.signal;
  pushUndo();
  if (fresh) {
    history = [];
    clearCanvas();
  }
  updateButtons();

  const r = await runInstruction(instruction, signal);
  busy = false;
  abort = null;

  if (r.total === 0 && (r.error || r.stopped)) {
    // Nothing was painted: back to the picture as it was (also undoes the clear).
    restoreUndo(undoStack.pop()!);
    if (r.error) input.value = instruction; // let the user retry easily
  }
  renderMessages();
  updateButtons();

  if (r.error) setStatus(r.total > 0 ? `${r.error} (kept ${r.total} strokes)` : r.error, true);
  else if (r.stopped) setStatus(`Stopped · ${r.total} strokes${tokensText(r)}`);
  else setStatus(`Done · ${r.steps} step${r.steps === 1 ? "" : "s"} · ${r.total} strokes${tokensText(r)}`);
  if (!r.error) input.focus();
}

function restoreUndo(entry: (typeof undoStack)[number]) {
  ctx.putImageData(entry.image, 0, 0);
  renderer.dry();
  history = entry.history;
  background = entry.background;
}

// ---- buttons ----
/** Send the typed instruction: as an edit, or with `fresh` as a new picture. */
function submitInstruction(fresh: boolean) {
  const text = input.value.trim();
  if (!text || busy) return;
  input.value = "";
  void paintInstruction(text, fresh);
}
composer.addEventListener("submit", (e) => {
  e.preventDefault();
  submitInstruction(false);
});
buttons.newPicture.addEventListener("click", () => submitInstruction(true));
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    // Ctrl+Enter starts a new picture (on an empty canvas it is the same as Enter).
    submitInstruction(e.ctrlKey || e.metaKey);
  }
});

buttons.stop.addEventListener("click", () => abort?.abort());

buttons.undo.addEventListener("click", () => {
  if (busy) return;
  const entry = undoStack.pop();
  if (!entry) return;
  restoreUndo(entry);
  renderMessages();
  updateButtons();
  setStatus("Undone");
});

buttons.repaint.addEventListener("click", async () => {
  const instructions = history.map((r) => r.instruction).filter(Boolean);
  if (busy || instructions.length === 0) return;
  const skipped = history.length - instructions.length;
  const n = instructions.length;
  const ok = confirm(
    `Repaint ${n} instruction${n === 1 ? "" : "s"} on a blank canvas as ${describeSettings()}?\n\n` +
      "The painter paints them anew, so the picture will come out different" +
      (skipped ? ` and ${skipped} loaded stroke set${skipped === 1 ? "" : "s"} without an instruction will be left out` : "") +
      ". Undo brings the current picture back.",
  );
  if (!ok) return;
  busy = true;
  abort = new AbortController();
  const signal = abort.signal;
  pushUndo();
  history = [];
  clearCanvas();
  updateButtons();

  const sum: RunResult = { total: 0, usageIn: 0, usageOut: 0, steps: 0, error: null, stopped: false };
  let finished = 0;
  for (const [i, instruction] of instructions.entries()) {
    const r = await runInstruction(instruction, signal, `Repainting ${i + 1}/${n} · `);
    sum.total += r.total;
    sum.usageIn += r.usageIn;
    sum.usageOut += r.usageOut;
    if (r.error || r.stopped) {
      sum.error = r.error;
      sum.stopped = r.stopped;
      break;
    }
    finished++;
  }
  busy = false;
  abort = null;
  if (sum.total === 0) restoreUndo(undoStack.pop()!); // nothing painted: keep the old picture
  renderMessages();
  updateButtons();

  const progress = `${finished}/${n} instructions · ${sum.total} strokes${tokensText(sum)}`;
  if (sum.error) setStatus(`${sum.error} (repainted ${progress})`, true);
  else if (sum.stopped) setStatus(`Repaint stopped · ${progress}${sum.total ? " (Undo brings the old picture back)" : ""}`);
  else setStatus(`Repainted · ${progress} (Undo brings the old picture back)`);
});

buttons.clear.addEventListener("click", () => {
  if (busy) return;
  pushUndo();
  history = [];
  clearCanvas();
  renderMessages();
  updateButtons();
  setStatus("Cleared (Undo brings it back)");
});

buttons.export.addEventListener("click", () => {
  canvas.toBlob((b) => b && downloadBlob(b, `vanbot-${Date.now()}.png`), "image/png");
});

buttons.save.addEventListener("click", () => {
  const log: StrokeLogFile = {
    app: "vanbot",
    version: 1,
    canvas: { width: config.canvasWidth, height: config.canvasHeight, background: config.backgroundColor },
    instructions: history,
  };
  downloadBlob(new Blob([JSON.stringify(log, null, 1)], { type: "application/json" }), `vanbot-strokes-${Date.now()}.json`);
});

buttons.load.addEventListener("click", () => loadFile.click());
loadFile.addEventListener("change", async () => {
  const file = loadFile.files?.[0];
  loadFile.value = "";
  if (!file || busy) return;
  let parsed;
  try {
    parsed = parseStrokeFile(JSON.parse(await file.text()));
  } catch (err) {
    setStatus(`Cannot load ${file.name}: ${(err as Error).message}`, true);
    return;
  }
  busy = true;
  abort = new AbortController();
  const signal = abort.signal;
  updateButtons();
  pushUndo();
  const isLog = parsed.background !== undefined;
  if (isLog) {
    // A full log replaces the painting.
    history = [];
    background = parsed.background!;
    fillBackground(ctx, background);
  }
  let total = 0;
  let dropped = 0;
  for (const item of parsed.instructions) {
    const rec: InstructionRecord = {
      instruction: item.instruction,
      style: item.style,
      medium: item.medium,
      paper: item.paper,
      steps: [],
      plans: item.plans,
    };
    history.push(rec);
    renderMessages();
    setStatus(`Replaying ${file.name}…`);
    // Steps are kept: wet-in-wet paint only bleeds within its own step.
    for (const raw of item.steps) {
      const res = sanitizeStrokes(raw, { canvasWidth: config.canvasWidth, canvasHeight: config.canvasHeight });
      dropped += res.dropped;
      rec.steps.push(res.strokes);
      // Stop skips the animation: the rest is painted at once.
      const painted = await animateStrokes(res.strokes, signal);
      renderer.renderStrokes(ctx, res.strokes.slice(painted));
      total += res.strokes.length;
    }
  }
  busy = false;
  abort = null;
  renderMessages();
  updateButtons();
  setStatus(`Loaded ${total} strokes from ${file.name}${dropped ? ` · dropped ${dropped} invalid` : ""}`, dropped > 0);
});

buttons.replay.addEventListener("click", async () => {
  if (busy || history.length === 0) return;
  busy = true;
  abort = new AbortController();
  const signal = abort.signal;
  updateButtons();
  // The canvas is the background plus all strokes in the history, so
  // repainting them reproduces it. Restore the exact image at the end anyway.
  const finalImage = ctx.getImageData(0, 0, canvas.width, canvas.height);
  fillBackground(ctx, background);
  const total = history.reduce((a, r) => a + r.steps.reduce((b, s) => b + s.length, 0), 0);
  let done = 0;
  outer: for (const rec of history) {
    for (const step of rec.steps) {
      const base = done;
      done += await animateStrokes(step, signal, (n) =>
        setStatus(`Replaying${rec.instruction ? ` "${rec.instruction}"` : ""} · ${base + n}/${total} strokes`),
      );
      if (signal.aborted) break outer;
    }
  }
  ctx.putImageData(finalImage, 0, 0);
  busy = false;
  abort = null;
  updateButtons();
  setStatus(signal.aborted ? `Replay stopped at ${done}/${total} strokes` : `Replayed ${total} strokes`);
});

// ---- draw speed ----
for (const s of DRAW_SPEEDS) speedSelect.add(new Option(s.name, s.id));
speedSelect.value = findDrawSpeed(localStorage.getItem(SPEED_KEY))?.id ?? DEFAULT_DRAW_SPEED;
speedSelect.addEventListener("change", () => {
  localStorage.setItem(SPEED_KEY, speedSelect.value);
  speedVersion++;
  wakeAll(); // end the current pause, Next wait or slow stroke so the new speed applies at once
  updateButtons();
});
buttons.next.addEventListener("click", () => wakeAll());
document.addEventListener("keydown", (e) => {
  // N draws the next stroke in step-by-step mode (not while typing).
  if (waitingForNext && (e.key === "n" || e.key === "N") && !(e.target instanceof HTMLTextAreaElement) && !(e.target instanceof HTMLInputElement)) {
    e.preventDefault();
    wakeAll();
  }
});

passwordForm.addEventListener("submit", (e) => {
  e.preventDefault();
  sessionStorage.setItem(PASSWORD_KEY, passwordInput.value);
  passwordInput.value = "";
  passwordForm.hidden = true;
  void init();
});

// ---- style personas ----
for (const s of STYLES) styleSelect.add(new Option(s.name, s.id));
function showStyleHint() {
  const style = findStyle(styleSelect.value);
  styleHint.textContent = style?.description ?? "";
  // The first option of Medium / Paper follows the style.
  mediumSelect.options[0].text = `Artist (${style?.defaultMedium ?? "digital"})`;
  // The default paper depends on the medium: the artist's own paper in its own medium, else the medium's.
  const chosen = isMedium(mediumSelect.value) ? mediumSelect.value : undefined;
  const paper = config.paperTexture || (style ? paintingMaterials(style, chosen).paper : "smooth");
  const source = config.paperTexture ? "Server" : chosen && chosen !== style?.defaultMedium ? "Medium" : "Artist";
  paperSelect.options[0].text = `${source} (${paper})`;
}
$<HTMLButtonElement>("artistInfo").addEventListener("click", () => {
  const style = findStyle(styleSelect.value);
  if (!style) return;
  showArtistInfo($<HTMLDialogElement>("artistDialog"), style, {
    medium: isMedium(mediumSelect.value) ? mediumSelect.value : undefined,
    paper: isPaper(paperSelect.value) ? paperSelect.value : undefined,
    serverPaper: isPaper(config.paperTexture) ? config.paperTexture : undefined,
  });
});
styleSelect.addEventListener("change", () => {
  localStorage.setItem(STYLE_KEY, styleSelect.value);
  showStyleHint();
  updateChangeNote();
});

// ---- medium and paper (override the style's defaults) ----
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
mediumSelect.add(new Option("Artist", ""));
for (const m of MEDIA) {
  const o = new Option(cap(m), m);
  o.title = MEDIUM_PARAMS[m].description;
  mediumSelect.add(o);
}
paperSelect.add(new Option("Artist", ""));
for (const p of PAPERS) {
  const o = new Option(cap(p), p);
  o.title = PAPER_PARAMS[p].description;
  paperSelect.add(o);
}
const savedMedium = localStorage.getItem(MEDIUM_KEY);
if (isMedium(savedMedium)) mediumSelect.value = savedMedium;
const savedPaper = localStorage.getItem(PAPER_KEY);
if (isPaper(savedPaper)) paperSelect.value = savedPaper;
mediumSelect.addEventListener("change", () => {
  localStorage.setItem(MEDIUM_KEY, mediumSelect.value);
  showStyleHint();
  updateChangeNote();
});
paperSelect.addEventListener("change", () => {
  localStorage.setItem(PAPER_KEY, paperSelect.value);
  updateChangeNote();
});

// ---- startup ----
async function init() {
  try {
    config = { ...DEFAULT_CONFIG, ...(await api<Partial<PublicConfig>>("/api/config")) };
    const saved = localStorage.getItem(STYLE_KEY);
    styleSelect.value = findStyle(saved) ? saved! : findStyle(config.defaultStyle) ? config.defaultStyle : STYLES[0].id;
    showStyleHint();
    setStatus(`Ready · ${config.canvasWidth}×${config.canvasHeight}${config.model ? ` · ${config.model}` : ""}`);
  } catch (err) {
    setStatus(`${(err as Error).message} (using default settings)`, true);
  }
  if (canvas.width !== config.canvasWidth || canvas.height !== config.canvasHeight || history.length === 0) {
    canvas.width = config.canvasWidth;
    canvas.height = config.canvasHeight;
    document.documentElement.style.setProperty("--canvas-aspect", `${config.canvasWidth} / ${config.canvasHeight}`);
    if (history.length === 0) clearCanvas();
  }
  renderMessages();
  updateButtons();
}

void init();
