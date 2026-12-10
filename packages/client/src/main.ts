import {
  cloneSurface,
  createBrushRenderer,
  finishPainting,
  pathLength,
  fillBackground,
  findMaster,
  findStyle,
  isMedium,
  isPaper,
  MASTERS,
  masterSteps,
  MEDIA,
  MEDIUM_PARAMS,
  PAPER_PARAMS,
  PAPERS,
  paintingMaterials,
  sanitizeStrokes,
  STYLES,
  type PaintEvent,
  type PaintRequest,
  type RunLogEvent,
  type PublicConfig,
  type Master,
  type Medium,
  type Paper,
  type SanitizedStroke,
  type StepTurn,
  type SurfaceMap,
} from "@vanbot/shared";
import { showArtistInfo, showMasterInfo } from "./artist-info.js";
import { browserCanvasFactory, canvasToBase64Png, downloadBlob, get2d } from "./canvas.js";
import { DEFAULT_CONFIG } from "./config.js";
import { initNotesView, rememberOpen, renderPlanBody, renderRemark, renderTimeline, techToggle, type TimelineEntry } from "./notes-view.js";
import { DEFAULT_DRAW_SPEED, DRAW_SPEEDS, findDrawSpeed, strokeDuration, type DrawSpeed } from "./speed.js";
import { parseStrokeFile, scaleStrokes, type InstructionRecord, type ParsedStrokeFile, type StrokeLogFile } from "./stroke-file.js";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("canvas");
const ctx = get2d(canvas);
/** The finished look (see finish.ts), shown over the canvas while idle. */
const finishedCanvas = $<HTMLCanvasElement>("finished");
const finishToggle = $<HTMLInputElement>("finish");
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
  export: $<HTMLButtonElement>("export"),
  save: $<HTMLButtonElement>("save"),
  load: $<HTMLButtonElement>("load"),
  replay: $<HTMLButtonElement>("replay"),
  next: $<HTMLButtonElement>("next"),
  newPicture: $<HTMLButtonElement>("newPicture"),
  repaint: $<HTMLButtonElement>("repaint"),
};
const modeHint = $<HTMLParagraphElement>("modeHint");
const settingsChoice = $<HTMLDivElement>("settingsChoice");
const settingsSummary = $<HTMLDivElement>("settingsSummary");
const loadFile = $<HTMLInputElement>("loadFile");
const styleSelect = $<HTMLSelectElement>("style");
const styleHint = $<HTMLParagraphElement>("styleHint");
const speedSelect = $<HTMLSelectElement>("speed");
const mediumSelect = $<HTMLSelectElement>("medium");
const paperSelect = $<HTMLSelectElement>("paper");
const mediaRow = $<HTMLDivElement>("mediaRow");

const MAX_UNDO = 30;
/**
 * Most memory the undo entries may take together: each holds the canvas pixels
 * and the paint-height map (8 bytes per pixel, 8 MB at 1024×1024). The newest
 * entry is always kept, however big.
 */
const MAX_UNDO_BYTES = 256 * 1024 * 1024;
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
/**
 * The artist, medium and paper of a picture. They are chosen while the canvas
 * is empty and stay fixed once something is painted, so every instruction of
 * a picture is painted the same way. The selects hold them.
 */
interface PictureSettings {
  style: string;
  medium: string;
  paper: string;
}
/** Each undo entry restores the canvas, the history and its settings as they were before. */
const undoStack: { image: ImageData; surface: SurfaceMap; history: InstructionRecord[]; background: string; settings: PictureSettings }[] = [];
let busy = false;
let abort: AbortController | null = null;
/** Run log: the picture on the canvas (a new one with every cleared canvas). */
let pictureId = newLogId();
const renderer = createBrushRenderer(browserCanvasFactory);

// ---- UI helpers ----
function setStatus(text: string, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle("error", isError);
}

function updateButtons() {
  scheduleFinish();
  buttons.send.disabled = busy;
  input.disabled = busy;
  buttons.stop.disabled = !busy;
  buttons.undo.disabled = busy || undoStack.length === 0;
  buttons.load.disabled = busy;
  buttons.save.disabled = busy || history.length === 0;
  buttons.replay.disabled = busy || history.length === 0;
  buttons.next.hidden = !drawSpeed().manual;
  buttons.next.disabled = !waitingForNext;
  buttons.next.classList.toggle("waiting", waitingForNext);

  // An empty canvas is a new picture: choose the artist, medium and paper,
  // then Paint. Once something is painted they are fixed and Edit changes the
  // picture; New picture starts over.
  const hasPicture = history.length > 0;
  const master = currentMaster();
  styleSelect.disabled = busy;
  mediumSelect.disabled = busy;
  paperSelect.disabled = busy;
  settingsChoice.hidden = hasPicture;
  settingsSummary.hidden = !hasPicture;
  settingsSummary.querySelector(".settings-text")!.textContent = describeSettings();
  mediaRow.hidden = master !== undefined;
  buttons.newPicture.disabled = busy || !hasPicture;
  buttons.repaint.hidden = repaintSource().length === 0;
  buttons.repaint.disabled = busy;
  if (master) {
    // A master paints one subject per sheet: no edits. New sheet paints the subject again.
    input.hidden = hasPicture;
    buttons.send.textContent = hasPicture ? "New sheet" : "Paint";
    buttons.send.title = hasPicture
      ? `${master.name} does not retouch a sheet: paint the same subject again on a new sheet (Undo brings this one back)`
      : `${master.name} paints this subject (Enter)`;
    input.placeholder = `Subject, e.g. ${master.subjectExample}`;
    modeHint.textContent = hasPicture
      ? `${master.name} does not retouch a finished sheet. New sheet paints the subject again; New picture lets you choose another subject or painter.`
      : `Master ${master.name} chooses the brushes, inks and paper. Name only the subject.`;
    return;
  }
  input.hidden = false;
  buttons.send.textContent = hasPicture ? "Edit" : "Paint";
  buttons.send.title = hasPicture ? "Change the current picture (Enter)" : "Paint a new picture (Enter)";
  input.placeholder = hasPicture ? "e.g. add a boat, make it night" : "e.g. paint a sunset over the sea";
  modeHint.textContent = hasPicture
    ? "Edit changes the current picture. New picture starts again with a blank canvas and a new artist, medium and paper."
    : "New picture: choose the artist or a master, then tell the painter what to paint.";
}

/** The master chosen in the Artist select, if it is one. */
function currentMaster(): Master | undefined {
  return findMaster(styleSelect.value);
}

/** Paper colour of a new picture: the master's, else the server's. */
function paperColor(): string {
  return currentMaster()?.background ?? config.backgroundColor;
}

function currentSettings(): PictureSettings {
  return { style: styleSelect.value, medium: mediumSelect.value, paper: paperSelect.value };
}

/** Show a picture's settings in the selects (not saved as the person's defaults). */
function applySettings(s: Partial<PictureSettings>) {
  if (s.style !== undefined && (findStyle(s.style) || findMaster(s.style))) styleSelect.value = s.style;
  if (s.medium !== undefined) mediumSelect.value = isMedium(s.medium) ? s.medium : "";
  if (s.paper !== undefined) paperSelect.value = isPaper(s.paper) ? s.paper : "";
  showStyleHint();
}

/** The picture's artist, medium and paper, e.g. "Impressionist · oil · rough paper". */
function describeSettings() {
  const master = currentMaster();
  if (master) return `Master ${master.name} · ${master.medium} · ${master.paper} paper`;
  const style = findStyle(styleSelect.value);
  const medium = mediumSelect.value || style?.defaultMedium || "digital";
  const paper = paperSelect.value || defaultPaper().paper;
  return `${style?.name ?? styleSelect.value} · ${medium} · ${paper} paper`;
}

/** The paper used when the person picks none, and where it comes from. */
function defaultPaper(): { paper: string; source: string } {
  const style = findStyle(styleSelect.value);
  // The artist's own paper in its own medium, else the medium's; the server setting wins over both.
  const chosen = isMedium(mediumSelect.value) ? mediumSelect.value : undefined;
  if (config.paperTexture) return { paper: config.paperTexture, source: "Server" };
  const paper = style ? paintingMaterials(style, chosen).paper : "smooth";
  return { paper, source: chosen && chosen !== style?.defaultMedium ? "Medium" : "Artist" };
}

/**
 * Instructions Repaint last can paint again: right after New picture (the
 * canvas is still empty), the instructions of the picture before it.
 */
function repaintSource(): string[] {
  if (history.length > 0) return [];
  const instructions = (undoStack.at(-1)?.history ?? []).map((r) => r.instruction).filter(Boolean);
  // A master paints one subject per sheet: the first instruction is the subject.
  return currentMaster() ? instructions.slice(0, 1) : instructions;
}

/** Open/closed state of each instruction's notes the person toggled; untoggled, only the latest is open. */
const notesOpen = new WeakMap<InstructionRecord, boolean>();
/** Open/closed state of the steps and sections inside each instruction's notes, by key. */
const stepsOpen = new WeakMap<InstructionRecord, Map<string, boolean>>();
/** The scratch canvas with each instruction's draft (DRAFT_STEP); kept for this session only, not saved. */
const draftCanvases = new WeakMap<InstructionRecord, HTMLCanvasElement>();
/** The step an instruction is painting now (0 = the study), and whether Claude has started painting it. */
const progress = new WeakMap<InstructionRecord, { step: number; painting: boolean }>();

/** Claude's plan and review for each step of one instruction, as a collapsible timeline. */
function renderNotes(rec: InstructionRecord, latest: boolean): HTMLElement {
  const plans = rec.plans ?? [];
  const active = progress.get(rec);
  const details = document.createElement("details");
  details.className = "notes";
  rememberOpen(details, notesOpen, rec, latest);
  const summary = document.createElement("summary");
  const realPlans = plans.filter((p) => p.step >= 1).length;
  const title = document.createElement("span");
  title.textContent = `Painter's notes${realPlans > 1 ? ` · ${realPlans} steps` : ""}`;
  const remarks = rec.remarks ?? [];
  const remarkOf = (n: number) => remarks.filter((r) => r.step === n).map((r) => r.text).join(" ") || undefined;
  summary.append(title, techToggle());
  details.append(summary);
  let open = stepsOpen.get(rec);
  if (!open) stepsOpen.set(rec, (open = new Map()));

  const draft = draftCanvases.get(rec);
  const stepNumbers = new Set([...plans, ...remarks].map((p) => p.step));
  if (draft) stepNumbers.add(0);
  if (active) stepNumbers.add(active.step);
  const steps = [...stepNumbers].sort((a, b) => a - b);

  // One finished step with a plain plan: no timeline needed.
  if (steps.length === 1 && steps[0] === 1 && !active && rec.steps.length <= 1) {
    const remark = remarkOf(1);
    if (remark) details.append(renderRemark(remark));
    if (plans.length) details.append(renderPlanBody(plans.map((p) => p.text).join("\n"), "plan", open, "s1"));
    return details;
  }
  const entries: TimelineEntry[] = steps.map((n) => {
    const text = plans.filter((p) => p.step === n).map((p) => p.text).join("\n") || undefined;
    let extra: HTMLElement | undefined;
    if (n === 0 && draft) {
      const figure = document.createElement("figure");
      figure.className = "draft";
      const caption = document.createElement("figcaption");
      caption.className = "step";
      caption.textContent = "Study · thrown away";
      figure.append(caption, draft);
      extra = figure;
    }
    return {
      key: `s${n}`,
      label: n === 0 ? "Study" : `Step ${n}`,
      text,
      remark: remarkOf(n),
      fallback: n === 0 ? "study" : "plan",
      state: active?.step === n ? (active.painting ? "painting" : "planning") : "done",
      extra,
      open: latest && n === steps.at(-1),
    };
  });
  details.append(renderTimeline(entries, open));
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
    // The artist is the picture's (shown above the composer), so it is not repeated here.
    meta.textContent = `${n} stroke${n === 1 ? "" : "s"}${rec.steps.length > 1 ? ` · ${rec.steps.length} steps` : ""}`;
    div.append(meta);
    messagesEl.append(div);
    if (rec.plans?.length || rec.remarks?.length || draftCanvases.has(rec) || progress.has(rec)) messagesEl.append(renderNotes(rec, rec === history.at(-1)));
  }
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function pushUndo() {
  undoStack.push({
    image: ctx.getImageData(0, 0, canvas.width, canvas.height),
    surface: cloneSurface(renderer.surface(ctx)),
    history: [...history],
    background,
    settings: currentSettings(),
  });
  const bytes = (e: (typeof undoStack)[number]) => e.image.data.byteLength + e.surface.data.byteLength;
  let total = undoStack.reduce((a, e) => a + bytes(e), 0);
  while (undoStack.length > 1 && (undoStack.length > MAX_UNDO || total > MAX_UNDO_BYTES)) total -= bytes(undoStack.shift()!);
}

function clearCanvas() {
  pictureId = newLogId();
  renderer.dry();
  background = paperColor();
  fillBackground(ctx, background);
  renderer.setSurface(ctx, null);
}

// ---- finished look ----
const FINISH_KEY = "vanbot.finish";

/** The picture's medium and paper, as the server resolves them for new strokes. */
function pictureMaterials(): { medium: Medium; paper: Paper } {
  const master = currentMaster();
  if (master) return { medium: master.medium as Medium, paper: master.paper as Paper };
  const style = findStyle(styleSelect.value);
  const medium = isMedium(mediumSelect.value) ? mediumSelect.value : (style?.defaultMedium ?? "digital");
  const paper = paperSelect.value || defaultPaper().paper;
  return { medium, paper: isPaper(paper) ? paper : "smooth" };
}

/** Paint the finished look of the canvas onto the overlay canvas and return it. */
function renderFinished(): HTMLCanvasElement {
  if (finishedCanvas.width !== canvas.width || finishedCanvas.height !== canvas.height) {
    finishedCanvas.width = canvas.width;
    finishedCanvas.height = canvas.height;
  }
  finishPainting(ctx, get2d(finishedCanvas), renderer.surface(ctx), pictureMaterials());
  return finishedCanvas;
}

let finishTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * Show the finished look while nothing is being painted (the plain canvas
 * while strokes are drawn). Called from updateButtons, i.e. whenever busy changes.
 */
function scheduleFinish() {
  if (finishTimer) clearTimeout(finishTimer);
  finishTimer = null;
  if (busy || !finishToggle.checked) {
    finishedCanvas.hidden = true;
    return;
  }
  // After the page has updated (it takes a few hundred ms on a big canvas).
  finishTimer = setTimeout(() => {
    finishTimer = null;
    if (busy || !finishToggle.checked) return;
    renderFinished();
    finishedCanvas.hidden = false;
  }, 30);
}

finishToggle.checked = localStorage.getItem(FINISH_KEY) === "1";
finishToggle.addEventListener("change", () => {
  localStorage.setItem(FINISH_KEY, finishToggle.checked ? "1" : "0");
  scheduleFinish();
});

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

/** A sortable id for the run log: 20261209-143012-a1b2c3. */
function newLogId(): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  return `${stamp}-${Math.floor(Math.random() * 0x1000000).toString(16).padStart(6, "0")}`;
}

/** Tell the server's run log what became of runs (only when RUN_LOG is on; failures are ignored). */
function reportRuns(event: RunLogEvent) {
  if (!config.runLog || event.runIds.length === 0) return;
  void request("/api/runlog", { method: "POST", body: JSON.stringify(event) }).catch(() => {});
}

/** Run ids of the instructions in a history. */
const runIdsOf = (records: InstructionRecord[]) => records.flatMap((r) => (r.runId ? [r.runId] : []));

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  return (await (await request(path, init)).json()) as T;
}

type PaintEnd = Extract<PaintEvent, { type: "end" }>;

/**
 * One paint step: POST /api/paint and read its newline-delimited JSON events.
 * Calls `onStroke` for each stroke, `onPlan` for Claude's plan and
 * `onRemark` for a master's remark as they arrive; resolves with the end event.
 */
async function paintStep(
  body: PaintRequest,
  signal: AbortSignal,
  onStroke: (stroke: unknown) => void,
  onPlan: (plan: string) => void,
  onRemark?: (remark: string) => void,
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
        else if (ev.type === "remark") onRemark?.(ev.remark);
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
  const master = currentMaster();
  const previousInstructions = master ? [] : history.map((r) => r.instruction).filter(Boolean);
  const style = styleSelect.value;
  // A master brings its own medium and paper.
  const medium = master ? "" : mediumSelect.value;
  const paper = master ? "" : paperSelect.value;
  const runId = newLogId();
  const record: InstructionRecord = { instruction, style, medium, paper, steps: [], runId };
  history.push(record);
  renderMessages();

  const maxSteps = master ? masterSteps(master, config.maxStepsPerInstruction) : config.maxStepsPerInstruction;
  let total = 0;
  /** Strokes so far as Claude wrote them (a master's seal counts once), for the server's prompts. */
  let written = 0;
  let usageIn = 0;
  let usageOut = 0;
  let error: string | null = null;
  let stopped = false;
  // The steps of this instruction so far, sent back so each step sees its
  // earlier plans and strokes (see StepTurn). Only ever appended to.
  let transcript: StepTurn[] = [];
  let transcriptBytes = 0;

  try {
    if (config.draftStep) {
      const draft = await paintDraft(record, { instruction, previousInstructions, style, medium, paper, runId }, signal, label);
      usageIn += draft.usageIn;
      usageOut += draft.usageOut;
      if (signal.aborted) throw new DOMException("Stopped", "AbortError");
      if (draft.turn) {
        transcript = [draft.turn];
        transcriptBytes = draft.turn.image.length + (draft.turn.draftImage?.length ?? 0) + JSON.stringify(draft.turn.assistant).length;
      }
    }
    for (let step = 1; step <= maxSteps; step++) {
      setStatus(`${label}Painting… step ${step}/${maxSteps} · ${total} strokes`);
      progress.set(record, { step, painting: false });
      renderMessages();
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
        totalStrokesSoFar: written,
        transcript,
        style,
        medium: medium || undefined,
        paper: paper || undefined,
        runId,
        pictureId,
      };

      // Strokes are drawn while Claude is still writing the next ones.
      const queue = new StrokeQueue();
      const response = paintStep(body, signal, (raw) => {
        // The server already sanitized; sanitize again so the client never trusts input blindly.
        const [stroke] = sanitizeStrokes([raw], { canvasWidth: config.canvasWidth, canvasHeight: config.canvasHeight, background }).strokes;
        // No count limit here: the server enforces the per-step limit on Claude's
        // strokes, and a master's seal arrives as several strokes that count as one.
        if (!stroke) return;
        queue.push(stroke);
        const now = progress.get(record);
        if (now && !now.painting) {
          now.painting = true;
          renderMessages();
        }
      }, (plan) => {
        (record.plans ??= []).push({ step, text: plan });
        progress.set(record, { step, painting: true });
        renderMessages();
      }, (remark) => {
        (record.remarks ??= []).push({ step, text: remark });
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
      const stepWritten = end.strokes ?? stepStrokes.length;
      written += stepWritten;
      if (end.done) break;
      if (end.turn) {
        transcript = [...transcript, { image, assistant: end.turn.assistant, strokes: stepWritten, cutOff: end.turn.cutOff, warnings: end.turn.warnings }];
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
  progress.delete(record);
  // Nothing was painted: drop the instruction again.
  if (total === 0 && (error || stopped)) history.pop();
  renderMessages();
  reportRuns({
    runIds: [runId],
    action: "end",
    image: config.runLog ? canvasToBase64Png(canvas, false) : undefined,
    result: { strokes: total, steps: record.steps.length, stopped, error, usageIn, usageOut },
  });
  return { total, usageIn, usageOut, steps: record.steps.length, error, stopped };
}

/**
 * The draft (DRAFT_STEP): Claude paints a quick study of the instruction on a
 * scratch copy of the canvas, shown in the painter's notes. Returns the turn
 * that step 1 continues from (missing if there is no usable draft). An error
 * other than Stop only loses the draft: step 1 then starts without it.
 */
async function paintDraft(
  record: InstructionRecord,
  req: { instruction: string; previousInstructions: string[]; style: string; medium: string; paper: string; runId: string },
  signal: AbortSignal,
  label: string,
): Promise<{ turn?: StepTurn; usageIn: number; usageOut: number }> {
  const scratch = document.createElement("canvas");
  scratch.width = canvas.width;
  scratch.height = canvas.height;
  const scratchCtx = get2d(scratch);
  scratchCtx.drawImage(canvas, 0, 0);
  draftCanvases.set(record, scratch);
  progress.set(record, { step: 0, painting: false });
  renderMessages();
  const image = canvasToBase64Png(canvas, config.gridOverlay);
  let n = 0;
  setStatus(`${label}Painting a study…`);
  renderer.dry();
  try {
    const end = await paintStep(
      {
        instruction: req.instruction,
        previousInstructions: req.previousInstructions,
        image,
        step: 1,
        totalStrokesSoFar: 0,
        transcript: [],
        style: req.style,
        medium: req.medium || undefined,
        paper: req.paper || undefined,
        runId: req.runId,
        pictureId,
        draft: true,
      },
      signal,
      (raw) => {
        const [stroke] = sanitizeStrokes([raw], { canvasWidth: config.canvasWidth, canvasHeight: config.canvasHeight, background }).strokes;
        if (!stroke) return;
        // No animation: the study is drawn as it arrives, in the notes.
        renderer.renderStroke(scratchCtx, stroke);
        n++;
        const now = progress.get(record);
        if (now && !now.painting) {
          now.painting = true;
          renderMessages();
        }
        setStatus(`${label}Painting a study… · ${n} strokes`);
      },
      (plan) => {
        (record.plans ??= []).push({ step: 0, text: plan });
        progress.set(record, { step: 0, painting: true });
        renderMessages();
      },
    );
    renderer.dry();
    const usage = { usageIn: end.usage.input, usageOut: end.usage.output };
    if (!end.turn || n === 0) return usage;
    const draftImage = canvasToBase64Png(scratch, config.gridOverlay);
    return { ...usage, turn: { image, assistant: end.turn.assistant, strokes: n, cutOff: end.turn.cutOff, warnings: end.turn.warnings, draft: true, draftImage } };
  } catch (err) {
    renderer.dry();
    if ((err as Error).name === "AbortError" || signal.aborted) throw err;
    console.warn(`Draft failed, painting without it: ${(err as Error).message}`);
    return { usageIn: 0, usageOut: 0 };
  }
}

/**
 * Run a busy action (painting, loading, replaying): the UI is unlocked again
 * afterwards even if something unexpected throws.
 */
async function whileBusy(action: (signal: AbortSignal) => Promise<void>) {
  busy = true;
  abort = new AbortController();
  try {
    await action(abort.signal);
  } catch (err) {
    console.error(err);
    setStatus(`Unexpected error: ${(err as Error).message}`, true);
  } finally {
    busy = false;
    abort = null;
    renderMessages();
    updateButtons();
  }
}

function tokensText(r: { usageIn: number; usageOut: number }) {
  return r.usageIn || r.usageOut ? ` · tokens in ${r.usageIn} / out ${r.usageOut}` : "";
}

/**
 * Paint an instruction: the first one of a new picture on the empty canvas,
 * or an edit of the current picture. Either way with the picture's settings.
 */
async function paintInstruction(instruction: string, opts: { undoPushed?: boolean } = {}) {
  if (busy) return;
  await whileBusy(async (signal) => {
    if (!opts.undoPushed) pushUndo();
    updateButtons();

    const r = await runInstruction(instruction, signal);
    busy = false;
    if (r.total === 0 && (r.error || r.stopped)) {
      // Nothing was painted: back to the picture as it was.
      restoreUndo(undoStack.pop()!);
      if (r.error) input.value = instruction; // let the user retry easily
    }
    renderMessages();
    updateButtons();
    showResult(r);
  });
}

/** The status line after painting an instruction. */
function showResult(r: RunResult) {
  if (r.error) setStatus(r.total > 0 ? `${r.error} (kept ${r.total} strokes)` : r.error, true);
  else if (r.stopped) setStatus(`Stopped · ${r.total} strokes${tokensText(r)}`);
  else setStatus(`Done · ${r.steps} step${r.steps === 1 ? "" : "s"} · ${r.total} strokes${tokensText(r)}`);
  if (!r.error) input.focus();
}

function restoreUndo(entry: (typeof undoStack)[number]) {
  ctx.putImageData(entry.image, 0, 0);
  renderer.setSurface(ctx, entry.surface);
  renderer.dry();
  history = entry.history;
  background = entry.background;
  applySettings(entry.settings);
}

// ---- buttons ----
function submitInstruction() {
  if (busy) return;
  if (currentMaster() && history.length > 0) {
    newSheet();
    return;
  }
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  void paintInstruction(text);
}

/** A master's New sheet: the same subject again on blank paper (Undo brings the old sheet back). */
function newSheet() {
  const subject = history.find((r) => r.instruction)?.instruction;
  if (!subject) return;
  // One undo entry for the old sheet: Undo (or a failed sheet with nothing painted) brings it back.
  pushUndo();
  history = [];
  clearCanvas();
  renderMessages();
  void paintInstruction(subject, { undoPushed: true });
}
composer.addEventListener("submit", (e) => {
  e.preventDefault();
  submitInstruction();
});
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    submitInstruction();
  }
});

/** Start a new picture: blank canvas, no instructions, settings open to choose again. */
buttons.newPicture.addEventListener("click", () => {
  if (busy || history.length === 0) return;
  pushUndo();
  history = [];
  clearCanvas();
  renderMessages();
  updateButtons();
  setStatus("New picture · choose the artist, medium and paper (Undo brings the old picture back)");
  styleSelect.focus();
});

buttons.stop.addEventListener("click", () => abort?.abort());

buttons.undo.addEventListener("click", () => {
  if (busy) return;
  const entry = undoStack.pop();
  if (!entry) return;
  // The runs Undo takes back: in the history now, not in the one restored.
  const kept = new Set(runIdsOf(entry.history));
  reportRuns({ runIds: runIdsOf(history).filter((id) => !kept.has(id)), action: "undo" });
  restoreUndo(entry);
  renderMessages();
  updateButtons();
  setStatus("Undone");
});

/**
 * Repaint last: right after New picture, paint the previous picture's
 * instructions again, in order, with the settings chosen for the new one.
 */
buttons.repaint.addEventListener("click", async () => {
  const instructions = repaintSource();
  if (busy || instructions.length === 0) return;
  const skipped = undoStack.at(-1)!.history.length - instructions.length;
  const n = instructions.length;
  const ok = confirm(
    `Repaint the last picture's ${n} instruction${n === 1 ? "" : "s"} as ${describeSettings()}?\n\n` +
      "The painter paints them anew, so the picture will come out different" +
      (skipped ? ` and ${skipped} loaded stroke set${skipped === 1 ? "" : "s"} without an instruction will be left out` : "") +
      ". Undo brings the last picture back.",
  );
  if (!ok) return;
  await whileBusy(async (signal) => {
    pushUndo();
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
    if (sum.total === 0) restoreUndo(undoStack.pop()!); // nothing painted: still the empty new picture

    const progress = `${finished}/${n} instructions · ${sum.total} strokes${tokensText(sum)}`;
    if (sum.error) setStatus(`${sum.error} (repainted ${progress})`, true);
    else if (sum.stopped) setStatus(`Repaint stopped · ${progress}`);
    else setStatus(`Repainted · ${progress}`);
  });
});

buttons.export.addEventListener("click", () => {
  reportRuns({ runIds: runIdsOf(history), action: "export" });
  const source = finishToggle.checked ? renderFinished() : canvas;
  source.toBlob((b) => b && downloadBlob(b, `vanbot-${Date.now()}.png`), "image/png");
});

buttons.save.addEventListener("click", () => {
  reportRuns({ runIds: runIdsOf(history), action: "save" });
  const log: StrokeLogFile = {
    app: "vanbot",
    version: 1,
    canvas: { width: config.canvasWidth, height: config.canvasHeight, background },
    instructions: history,
  };
  downloadBlob(new Blob([JSON.stringify(log, null, 1)], { type: "application/json" }), `vanbot-strokes-${Date.now()}.json`);
});

buttons.load.addEventListener("click", () => loadFile.click());
loadFile.addEventListener("change", async () => {
  const file = loadFile.files?.[0];
  loadFile.value = "";
  if (!file || busy) return;
  let parsed: ParsedStrokeFile;
  try {
    parsed = parseStrokeFile(JSON.parse(await file.text()));
  } catch (err) {
    setStatus(`Cannot load ${file.name}: ${(err as Error).message}`, true);
    return;
  }
  await whileBusy(async (signal) => {
    updateButtons();
    pushUndo();
    if (parsed.log) {
      // A full log replaces the painting, with its settings (from its first
      // instruction; old logs that do not record them keep the current ones).
      history = [];
      const first = parsed.instructions.find((r) => r.style !== undefined);
      if (first) applySettings({ style: first.style, medium: first.medium ?? "", paper: first.paper ?? "" });
      pictureId = newLogId();
      background = parsed.background ?? paperColor();
      fillBackground(ctx, background);
      renderer.setSurface(ctx, null);
    }
    // A log painted on another canvas size is scaled to this one.
    const from = parsed.canvas ?? { width: config.canvasWidth, height: config.canvasHeight };
    const sx = config.canvasWidth / from.width;
    const sy = config.canvasHeight / from.height;
    const scaled = sx !== 1 || sy !== 1;
    // Eraser strokes paint the background of the canvas they land on.
    const sanitizeOpts = (width: number, height: number) => ({ canvasWidth: width, canvasHeight: height, background });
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
        remarks: item.remarks,
      };
      history.push(rec);
      renderMessages();
      setStatus(`Replaying ${file.name}…`);
      // Steps are kept: wet-in-wet paint only bleeds within its own step.
      for (const raw of item.steps) {
        let res = sanitizeStrokes(raw, sanitizeOpts(from.width, from.height));
        if (scaled) res = { ...res, strokes: sanitizeStrokes(scaleStrokes(res.strokes, sx, sy), sanitizeOpts(config.canvasWidth, config.canvasHeight)).strokes };
        dropped += res.dropped;
        rec.steps.push(res.strokes);
        // Stop skips the animation: the rest is painted at once.
        const painted = await animateStrokes(res.strokes, signal);
        renderer.renderStrokes(ctx, res.strokes.slice(painted));
        total += res.strokes.length;
      }
    }
    const sizeNote = scaled ? ` · scaled from ${from.width}×${from.height}` : "";
    setStatus(`Loaded ${total} strokes from ${file.name}${sizeNote}${dropped ? ` · dropped ${dropped} invalid` : ""}`, dropped > 0);
  });
});

buttons.replay.addEventListener("click", async () => {
  if (busy || history.length === 0) return;
  await whileBusy(async (signal) => {
    updateButtons();
    // The canvas is the background plus all strokes in the history, so
    // repainting them reproduces it. Restore the exact image at the end anyway.
    const finalImage = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const finalSurface = cloneSurface(renderer.surface(ctx));
    fillBackground(ctx, background);
    renderer.setSurface(ctx, null);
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
    renderer.setSurface(ctx, finalSurface);
    setStatus(signal.aborted ? `Replay stopped at ${done}/${total} strokes` : `Replayed ${total} strokes`);
  });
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
{
  const artists = document.createElement("optgroup");
  artists.label = "Artists";
  for (const s of STYLES) artists.append(new Option(s.name, s.id));
  const masters = document.createElement("optgroup");
  masters.label = "Masters (subject only)";
  for (const m of MASTERS) masters.append(new Option(`${m.name} (master)`, m.id));
  styleSelect.append(artists, masters);
}
function showStyleHint() {
  scheduleFinish(); // the medium and paper may have changed
  const master = currentMaster();
  const style = findStyle(styleSelect.value);
  styleHint.textContent = master?.description ?? style?.description ?? "";
  // A blank canvas shows the paper of the chosen painter.
  if (history.length === 0 && !busy && background !== paperColor()) clearCanvas();
  if (master) {
    updateButtons();
    return;
  }
  // The first option of Medium / Paper follows the style.
  mediumSelect.options[0].text = `Artist (${style?.defaultMedium ?? "digital"})`;
  const { paper, source } = defaultPaper();
  paperSelect.options[0].text = `${source} (${paper})`;
}
for (const button of document.querySelectorAll<HTMLButtonElement>(".artist-info")) {
  button.addEventListener("click", () => {
    const master = currentMaster();
    if (master) {
      showMasterInfo($<HTMLDialogElement>("artistDialog"), master);
      return;
    }
    const style = findStyle(styleSelect.value);
    if (!style) return;
    showArtistInfo($<HTMLDialogElement>("artistDialog"), style, {
      medium: isMedium(mediumSelect.value) ? mediumSelect.value : undefined,
      paper: isPaper(paperSelect.value) ? paperSelect.value : undefined,
      serverPaper: isPaper(config.paperTexture) ? config.paperTexture : undefined,
    });
  });
}
styleSelect.addEventListener("change", () => {
  localStorage.setItem(STYLE_KEY, styleSelect.value);
  showStyleHint();
  updateButtons();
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
});
paperSelect.addEventListener("change", () => {
  localStorage.setItem(PAPER_KEY, paperSelect.value);
  scheduleFinish();
});

// ---- startup ----
initNotesView();
async function init() {
  try {
    config = { ...DEFAULT_CONFIG, ...(await api<Partial<PublicConfig>>("/api/config")) };
    const saved = localStorage.getItem(STYLE_KEY);
    styleSelect.value = findStyle(saved) || findMaster(saved) ? saved! : findStyle(config.defaultStyle) ? config.defaultStyle : STYLES[0].id;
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
