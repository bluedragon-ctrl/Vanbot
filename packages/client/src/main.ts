import {
  createBrushRenderer,
  fillBackground,
  findStyle,
  sanitizeStrokes,
  STYLES,
  type PaintRequest,
  type PaintResponse,
  type PublicConfig,
  type SanitizedStroke,
} from "@vanbot/shared";
import { browserCanvasFactory, canvasToBase64Png, downloadBlob, get2d } from "./canvas.js";
import { DEFAULT_CONFIG } from "./config.js";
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
};
const loadFile = $<HTMLInputElement>("loadFile");
const styleSelect = $<HTMLSelectElement>("style");
const styleHint = $<HTMLParagraphElement>("styleHint");

const MAX_UNDO = 30;
const PASSWORD_KEY = "vanbot.password";
const STYLE_KEY = "vanbot.style";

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
/** Each undo entry restores the canvas and the history as they were before. */
const undoStack: { image: ImageData; history: InstructionRecord[] }[] = [];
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
  styleSelect.disabled = busy;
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
  undoStack.push({ image: ctx.getImageData(0, 0, canvas.width, canvas.height), history: [...history] });
  if (undoStack.length > MAX_UNDO) undoStack.shift();
}

function clearCanvas() {
  fillBackground(ctx, config.backgroundColor);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Animate strokes one at a time. Stops early if the signal aborts. */
async function animateStrokes(strokes: SanitizedStroke[], signal: AbortSignal | null, onStroke?: (i: number) => void) {
  const delay = config.animationMsPerStroke;
  for (let i = 0; i < strokes.length; i++) {
    if (signal?.aborted) return i;
    renderer.renderStroke(ctx, strokes[i]);
    onStroke?.(i + 1);
    if (delay > 0) await sleep(delay);
    else if (i % 20 === 19) await sleep(0); // keep the page responsive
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
  history = entry.history;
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
  updateButtons();
  pushUndo();
  const isLog = parsed.background !== undefined;
  if (isLog) {
    // A full log replaces the painting.
    history = [];
    fillBackground(ctx, parsed.background!);
  }
  let total = 0;
  let dropped = 0;
  for (const item of parsed.instructions) {
    const res = sanitizeStrokes(item.strokes, { canvasWidth: config.canvasWidth, canvasHeight: config.canvasHeight });
    dropped += res.dropped;
    const rec: InstructionRecord = { instruction: item.instruction, style: item.style, steps: [res.strokes] };
    history.push(rec);
    renderMessages();
    setStatus(`Replaying ${file.name}…`);
    await animateStrokes(res.strokes, null);
    total += res.strokes.length;
  }
  busy = false;
  renderMessages();
  updateButtons();
  setStatus(`Loaded ${total} strokes from ${file.name}${dropped ? ` · dropped ${dropped} invalid` : ""}`, dropped > 0);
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
  styleHint.textContent = findStyle(styleSelect.value)?.description ?? "";
}
styleSelect.addEventListener("change", () => {
  localStorage.setItem(STYLE_KEY, styleSelect.value);
  showStyleHint();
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
