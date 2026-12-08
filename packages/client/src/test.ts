import { createBrushRenderer, fillBackground, MEDIA, MEDIUM_PARAMS, PAPER_PARAMS, PAPERS, sanitizeStrokes } from "@vanbot/shared";
import { browserCanvasFactory, downloadBlob, drawGridOverlay, get2d } from "./canvas.js";
import { DEFAULT_CONFIG, fetchConfig } from "./config.js";
import { parseStrokeFile } from "./stroke-file.js";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const canvas = $<HTMLCanvasElement>("canvas");
const gridLayer = $<HTMLCanvasElement>("gridLayer");
const textarea = $<HTMLTextAreaElement>("json");
const select = $<HTMLSelectElement>("example");
const status = $<HTMLDivElement>("status");
const clearFirst = $<HTMLInputElement>("clearFirst");
const animate = $<HTMLInputElement>("animate");
const grid = $<HTMLInputElement>("grid");
const medium = $<HTMLSelectElement>("medium");
const paper = $<HTMLSelectElement>("paper");
const useTexture = $<HTMLInputElement>("useTexture");
const texture = $<HTMLInputElement>("texture");
const useLoad = $<HTMLInputElement>("useLoad");
const load = $<HTMLInputElement>("load");
const useColor2 = $<HTMLInputElement>("useColor2");
const color2 = $<HTMLInputElement>("color2");
const wet = $<HTMLInputElement>("wet");

/** Apply the paint-effect overrides from the controls to raw strokes. */
function applyOverrides(raw: unknown[]): unknown[] {
  const o: Record<string, unknown> = {};
  if (medium.value) o.medium = medium.value;
  if (paper.value) o.paper = paper.value;
  if (useTexture.checked) o.texture = Number(texture.value);
  if (useLoad.checked) o.load = Number(load.value);
  if (useColor2.checked) o.color2 = color2.value;
  if (wet.checked) o.wet = true;
  if (Object.keys(o).length === 0) return raw;
  return raw.map((s) => (s && typeof s === "object" ? { ...s, ...o } : s));
}

// Example stroke files from the repo's examples/ folder, bundled at build time.
const examples = import.meta.glob("../../../examples/**/*.json", { eager: true, query: "?raw", import: "default" }) as Record<
  string,
  string
>;

let config = DEFAULT_CONFIG;
const renderer = createBrushRenderer(browserCanvasFactory);
let busy = false;

function setStatus(text: string, isError = false) {
  status.textContent = text;
  status.classList.toggle("error", isError);
}

function clearCanvas() {
  fillBackground(get2d(canvas), config.backgroundColor);
}

async function render() {
  if (busy) return;
  let json: unknown;
  try {
    json = JSON.parse(textarea.value);
  } catch (e) {
    setStatus(`Invalid JSON: ${(e as Error).message}`, true);
    return;
  }
  let raw: unknown[];
  try {
    raw = parseStrokeFile(json).instructions.flatMap((i) => i.strokes);
  } catch (e) {
    setStatus((e as Error).message, true);
    return;
  }
  const { strokes, dropped } = sanitizeStrokes(applyOverrides(raw), {
    canvasWidth: config.canvasWidth,
    canvasHeight: config.canvasHeight,
    background: config.backgroundColor,
  });
  if (clearFirst.checked) clearCanvas();
  const ctx = get2d(canvas);
  const t0 = performance.now();
  busy = true;
  // One Render = one step: earlier paint has dried.
  renderer.dry();
  try {
    for (const s of strokes) {
      renderer.renderStroke(ctx, s);
      if (animate.checked) await new Promise((r) => setTimeout(r, config.animationMsPerStroke));
    }
  } finally {
    busy = false;
  }
  const ms = Math.round(performance.now() - t0);
  setStatus(`Rendered ${strokes.length} strokes in ${ms} ms${dropped ? ` · dropped ${dropped} invalid` : ""}`, dropped > 0);
}

function updateGrid() {
  gridLayer.hidden = !grid.checked;
  if (grid.checked) {
    const g = get2d(gridLayer);
    g.clearRect(0, 0, gridLayer.width, gridLayer.height);
    drawGridOverlay(g, gridLayer.width, gridLayer.height);
  }
}

async function init() {
  try {
    config = await fetchConfig();
  } catch {
    // No server running: the test page works stand-alone with defaults.
  }
  for (const c of [canvas, gridLayer]) {
    c.width = config.canvasWidth;
    c.height = config.canvasHeight;
  }
  document.documentElement.style.setProperty("--canvas-aspect", `${config.canvasWidth} / ${config.canvasHeight}`);
  clearCanvas();

  for (const path of Object.keys(examples).sort()) {
    const opt = document.createElement("option");
    opt.value = path;
    opt.textContent = path.split("/").pop()!.replace(/\.json$/, "");
    select.append(opt);
  }
  select.addEventListener("change", () => {
    if (!select.value) return;
    textarea.value = examples[select.value];
    void render();
  });
  $("render").addEventListener("click", () => void render());
  $("clear").addEventListener("click", () => {
    clearCanvas();
    setStatus("Cleared");
  });
  $("export").addEventListener("click", () => {
    canvas.toBlob((b) => b && downloadBlob(b, "vanbot-test.png"), "image/png");
  });
  grid.addEventListener("change", updateGrid);
  for (const m of MEDIA) {
    const opt = document.createElement("option");
    opt.value = m;
    opt.textContent = m;
    opt.title = MEDIUM_PARAMS[m].description;
    medium.append(opt);
  }
  for (const p of PAPERS) {
    const opt = document.createElement("option");
    opt.value = p;
    opt.textContent = p;
    opt.title = PAPER_PARAMS[p].description;
    paper.append(opt);
  }
  // Re-render on every effect change (with Clear first, so it is a live preview).
  for (const el of [medium, paper, useTexture, texture, useLoad, load, useColor2, color2, wet]) {
    el.addEventListener("input", () => {
      $("textureOut").textContent = texture.value;
      $("loadOut").textContent = load.value;
      if (textarea.value.trim()) void render();
    });
  }
  textarea.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void render();
  });
  setStatus(`Canvas ${config.canvasWidth}×${config.canvasHeight}. Ctrl+Enter renders.`);
}

void init();
