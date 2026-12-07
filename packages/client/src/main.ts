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
  sanitizeStrokes,
  STYLES,
  type PaintRequest,
  type PaintResponse,
  type PublicConfig,
  type SanitizedStroke,
} from "@vanbot/shared";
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
};
const loadFile = $<HTMLInputElement>("loadFile");
const styleSelect = $<HTMLSelectElement>("style");
const styleHint = $<HTMLParagraphElement>("styleHint");
const speedSelect = $<HTMLSelectElement>("speed");
const mediumSelect = $<HTMLSelectElement>("medium");
const paperSelect = $<HTMLSelectElement>("paper");

const MAX_UNDO = 30;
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
 * Animate strokes one at a time at the chosen draw speed. Stops early if the
 * signal aborts; a stroke interrupted halfway is removed again.
 * Returns the number of strokes painted completely.
 */
async function animateStrokes(strokes: SanitizedStroke[], signal: AbortSignal | null, onStroke?: (i: number) => void) {
  // One call = one step: paint from earlier steps has dried (wet-in-wet only within a step).
  renderer.dry();
  for (let i = 0; i < strokes.length; i++) {
    if (signal?.aborted) return i;
    let speed = drawSpeed();
    if (speed.manual) {
      await waitForNext(signal);
      if (signal?.aborted) return i;
      speed = drawSpeed(); // the speed may have changed while waiting
    }
    const ms = strokeDuration(speed, pathLength(strokes[i]));
    if (ms > 0) {
      if (!(await drawGradually(strokes[i], ms, signal))) return i;
    } else {
      renderer.renderStroke(ctx, strokes[i]);
    }
    onStroke?.(i + 1);
    const pause = speed.pauseMs ?? config.animationMsPerStroke;
    if (pause > 0) await wait(pause, signal);
    else if (i % 20 === 19) await wait(0, signal); // keep the page responsive
  }
  return strokes.length;
}

// ---- API ----
function headers(): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json" };
  const pw = sessionStorage.getItem(PASSWORD_KEY);
  if (pw) h["x-app-password"] = pw;
  return h;
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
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
  return (await res.json()) as T;
}

function showPasswordForm() {
  passwordForm.hidden = false;
  passwordInput.focus();
}

// ---- the step loop ----
async function paintInstruction(instruction: string) {
  if (busy) return;
  busy = true;
  abort = new AbortController();
  const signal = abort.signal;
  updateButtons();

  pushUndo();
  const previousInstructions = history.map((r) => r.instruction).filter(Boolean);
  const style = styleSelect.value;
  const record: InstructionRecord = { instruction, style, steps: [] };
  history.push(record);
  renderMessages();

  const maxSteps = config.maxStepsPerInstruction;
  let total = 0;
  let usageIn = 0;
  let usageOut = 0;
  let error: string | null = null;
  let stopped = false;

  try {
    for (let step = 1; step <= maxSteps; step++) {
      setStatus(`Painting… step ${step}/${maxSteps} · ${total} strokes`);
      const body: PaintRequest = {
        instruction,
        previousInstructions,
        image: canvasToBase64Png(canvas, config.gridOverlay),
        step,
        totalStrokesSoFar: total,
        style,
        medium: mediumSelect.value || undefined,
        paper: paperSelect.value || undefined,
      };
      const res = await api<PaintResponse>("/api/paint", { method: "POST", body: JSON.stringify(body), signal });
      usageIn += res.usage.input;
      usageOut += res.usage.output;

      // The server already sanitized; sanitize again so the client never trusts input blindly.
      const { strokes } = sanitizeStrokes(res.strokes, {
        canvasWidth: config.canvasWidth,
        canvasHeight: config.canvasHeight,
        maxStrokes: config.maxStrokesPerStep,
      });
      const stepStrokes: SanitizedStroke[] = [];
      record.steps.push(stepStrokes);
      await animateStrokes(strokes, signal, (n) => {
        stepStrokes.push(strokes[n - 1]);
        setStatus(`Painting… step ${step}/${maxSteps} · ${total + n} strokes`);
      });
      total += stepStrokes.length;
      renderMessages();
      if (signal.aborted) {
        stopped = true;
        break;
      }
      if (res.done) break;
    }
  } catch (err) {
    if ((err as Error).name === "AbortError" || signal.aborted) stopped = true;
    else error = (err as Error).message;
  } finally {
    busy = false;
    abort = null;
  }

  if (total === 0 && (error || stopped)) {
    // Nothing was painted: drop the instruction and its undo entry.
    history.pop();
    undoStack.pop();
    if (error) input.value = instruction; // let the user retry easily
  }
  renderMessages();
  updateButtons();

  const tokens = usageIn || usageOut ? ` · tokens in ${usageIn} / out ${usageOut}` : "";
  const steps = record.steps.length;
  if (error) setStatus(total > 0 ? `${error} (kept ${total} strokes)` : error, true);
  else if (stopped) setStatus(`Stopped · ${total} strokes${tokens}`);
  else setStatus(`Done · ${steps} step${steps === 1 ? "" : "s"} · ${total} strokes${tokens}`);
  if (!error) input.focus();
}

// ---- buttons ----
composer.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || busy) return;
  input.value = "";
  void paintInstruction(text);
});
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    composer.requestSubmit();
  }
});

buttons.stop.addEventListener("click", () => abort?.abort());

buttons.undo.addEventListener("click", () => {
  const entry = undoStack.pop();
  if (!entry || busy) return;
  ctx.putImageData(entry.image, 0, 0);
  renderer.dry();
  history = entry.history;
  background = entry.background;
  renderMessages();
  updateButtons();
  setStatus("Undone");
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
    const rec: InstructionRecord = { instruction: item.instruction, style: item.style, steps: [] };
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
  mediumSelect.options[0].text = `Style (${style?.defaultMedium ?? "digital"})`;
  const paper = config.paperTexture || style?.defaultPaper || "smooth";
  paperSelect.options[0].text = `${config.paperTexture ? "Server" : "Style"} (${paper})`;
}
styleSelect.addEventListener("change", () => {
  localStorage.setItem(STYLE_KEY, styleSelect.value);
  showStyleHint();
});

// ---- medium and paper (override the style's defaults) ----
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
mediumSelect.add(new Option("Style", ""));
for (const m of MEDIA) {
  const o = new Option(cap(m), m);
  o.title = MEDIUM_PARAMS[m].description;
  mediumSelect.add(o);
}
paperSelect.add(new Option("Style", ""));
for (const p of PAPERS) {
  const o = new Option(cap(p), p);
  o.title = PAPER_PARAMS[p].description;
  paperSelect.add(o);
}
const savedMedium = localStorage.getItem(MEDIUM_KEY);
if (isMedium(savedMedium)) mediumSelect.value = savedMedium;
const savedPaper = localStorage.getItem(PAPER_KEY);
if (isPaper(savedPaper)) paperSelect.value = savedPaper;
mediumSelect.addEventListener("change", () => localStorage.setItem(MEDIUM_KEY, mediumSelect.value));
paperSelect.addEventListener("change", () => localStorage.setItem(PAPER_KEY, paperSelect.value));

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
