/**
 * A/B test of DRAFT_STEP against the real API: paints each test instruction
 * headless (the same brush engine as the browser, in Node), once without and
 * once with the draft (study), the way the web client runs its steps.
 *
 * Usage: npx tsx --conditions=source tools/ab-draft.ts [--model=claude-sonnet-5-5] [--runs=1] [--only=sunset,heron] [--out=logs/ab-draft] [--parallel=8]
 * Writes per run <out>/<case>-<variant>-<n>.png (and -study.png), a run log
 * (analyze-runs --by=draft), summary.json, and per case <out>/<case>-sheet.png:
 * study | without draft | with draft. Costs real API calls.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createCanvas, type Canvas } from "@napi-rs/canvas";
import { createBrushRenderer, fillBackground, type CanvasFactory, type Context2DLike, type StepTurn } from "@vanbot/shared";
import { collectPaint, createPainter } from "../packages/server/src/claude.js";
import { config, REPO_ROOT } from "../packages/server/src/config.js";
import { drawGrid } from "../packages/server/src/mcp/studio.js";

const opt = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const model = opt("model") ?? "claude-sonnet-5-5";
const runs = Number(opt("runs") ?? 1);
const out = resolve(REPO_ROOT, opt("out") ?? "logs/ab-draft");
const only = opt("only")?.split(",");
mkdirSync(out, { recursive: true });

const CASES = [
  { id: "sunset", style: "classic", instruction: "paint a sunset over the sea with a sailboat" },
  { id: "poppies", style: "impressionist", instruction: "a field of red poppies with a small farmhouse and trees on the horizon" },
  { id: "lighthouse", style: "watercolor", instruction: "a lighthouse on a rocky cliff above stormy waves" },
  { id: "heron", style: "ink", instruction: "a heron standing in reeds under a red moon" },
].filter((c) => !only || only.includes(c.id));

const W = config.CANVAS_WIDTH;
const H = config.CANVAS_HEIGHT;
const factory = ((w: number, h: number) => createCanvas(w, h)) as unknown as CanvasFactory;
const base = { ...config, MODEL: model, RUN_LOG: true, RUN_LOG_DIR: out };
const painters = { plain: createPainter({ ...base, DRAFT_STEP: false }), draft: createPainter({ ...base, DRAFT_STEP: true }) };

const png = (c: Canvas, grid: boolean) => {
  if (!grid) return c.toBuffer("image/png");
  const copy = createCanvas(W, H);
  const g = copy.getContext("2d");
  g.drawImage(c, 0, 0);
  drawGrid(g, W, H);
  return copy.toBuffer("image/png");
};
const b64 = (c: Canvas) => png(c, config.GRID_OVERLAY).toString("base64");

interface Result {
  case: string;
  variant: "plain" | "draft";
  n: number;
  steps: number;
  strokes: number;
  studyStrokes: number;
  tokensIn: number;
  tokensOut: number;
  seconds: number;
  plans: string[];
  error?: string;
}

async function run(c: (typeof CASES)[number], variant: "plain" | "draft", n: number): Promise<Result> {
  const painter = painters[variant];
  const renderer = createBrushRenderer(factory);
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d") as unknown as Context2DLike;
  fillBackground(ctx, config.BACKGROUND_COLOR);
  const runId = `ab-${c.id}-${variant}-${n}-${Date.now().toString(36)}`;
  const r: Result = { case: c.id, variant, n, steps: 0, strokes: 0, studyStrokes: 0, tokensIn: 0, tokensOut: 0, seconds: 0, plans: [] };
  const args = { instruction: c.instruction, previousInstructions: [], style: c.style, runId, pictureId: runId };
  const t0 = Date.now();
  let transcript: StepTurn[] = [];
  try {
    if (variant === "draft") {
      const image = b64(canvas);
      const res = await collectPaint(painter.paint({ ...args, imageBase64: image, step: 1, totalStrokesSoFar: 0, draft: true }));
      r.tokensIn += res.usage.input;
      r.tokensOut += res.usage.output;
      if (res.plan) r.plans.push(`STUDY: ${res.plan}`);
      const scratch = createCanvas(W, H);
      const sctx = scratch.getContext("2d");
      sctx.drawImage(canvas, 0, 0);
      renderer.dry();
      renderer.renderStrokes(sctx as unknown as Context2DLike, res.strokes);
      renderer.dry();
      r.studyStrokes = res.strokes.length;
      writeFileSync(`${out}/${c.id}-draft-${n}-study.png`, png(scratch, false));
      if (res.turn && res.strokes.length) {
        transcript = [{ image, assistant: res.turn.assistant, strokes: res.strokes.length, cutOff: res.turn.cutOff, draft: true, draftImage: b64(scratch) }];
      }
    }
    for (let step = 1; step <= config.MAX_STEPS_PER_INSTRUCTION; step++) {
      const image = b64(canvas);
      const res = await collectPaint(painter.paint({ ...args, imageBase64: image, step, totalStrokesSoFar: r.strokes, transcript }));
      r.tokensIn += res.usage.input;
      r.tokensOut += res.usage.output;
      if (res.plan) r.plans.push(`STEP ${step}: ${res.plan}`);
      renderer.dry();
      renderer.renderStrokes(ctx, res.strokes);
      r.strokes += res.strokes.length;
      r.steps = step;
      console.log(`[${c.id} ${variant} #${n}] step ${step}: ${res.strokes.length} strokes, done=${res.done}`);
      if (res.done) break;
      transcript = res.turn ? [...transcript, { image, assistant: res.turn.assistant, strokes: res.strokes.length, cutOff: res.turn.cutOff, warnings: res.turn.warnings }] : [];
    }
  } catch (err) {
    r.error = (err as Error).message;
    console.error(`[${c.id} ${variant} #${n}] ${r.error}`);
  }
  r.seconds = Math.round((Date.now() - t0) / 1000);
  writeFileSync(`${out}/${c.id}-${variant}-${n}.png`, png(canvas, false));
  return r;
}

/** One sheet per case: for each run, study | without draft | with draft. */
async function sheet(caseId: string) {
  const { loadImage } = await import("@napi-rs/canvas");
  const T = 400;
  const cols = 3;
  const s = createCanvas(cols * T + (cols + 1) * 10, runs * (T + 30) + 10);
  const g = s.getContext("2d");
  g.fillStyle = "#ddd";
  g.fillRect(0, 0, s.width, s.height);
  g.font = "16px sans-serif";
  g.fillStyle = "#222";
  for (let n = 1; n <= runs; n++) {
    const files = [`${caseId}-draft-${n}-study.png`, `${caseId}-plain-${n}.png`, `${caseId}-draft-${n}.png`];
    const labels = ["study (thrown away)", "WITHOUT draft", "WITH draft"];
    for (let i = 0; i < cols; i++) {
      const x = 10 + i * (T + 10);
      const y = 10 + (n - 1) * (T + 30);
      g.fillText(`${labels[i]} #${n}`, x, y + 16);
      try {
        g.drawImage(await loadImage(`${out}/${files[i]}`), x, y + 24, T, T);
      } catch {
        /* missing image */
      }
    }
  }
  writeFileSync(`${out}/${caseId}-sheet.png`, s.toBuffer("image/png"));
}

console.log(`A/B draft test: model=${model}, ${CASES.length} cases × ${runs} run(s) × 2 variants → ${out}`);
// At most --parallel runs at once (rate limits).
const parallel = Number(opt("parallel") ?? 8);
const tasks = CASES.flatMap((c) => Array.from({ length: runs }, (_, i) => [() => run(c, "plain", i + 1), () => run(c, "draft", i + 1)])).flat();
const results: Result[] = [];
let next = 0;
await Promise.all(
  Array.from({ length: Math.min(parallel, tasks.length) }, async () => {
    while (next < tasks.length) {
      const i = next++;
      results[i] = await tasks[i]();
    }
  }),
);
writeFileSync(`${out}/summary.json`, JSON.stringify(results, null, 1));
for (const c of CASES) await sheet(c.id);
console.log("\ncase        variant  n steps strokes study  in(k) out(k)  sec  error");
for (const r of results) {
  console.log(
    `${r.case.padEnd(11)} ${r.variant.padEnd(8)} ${r.n} ${String(r.steps).padStart(5)} ${String(r.strokes).padStart(7)} ${String(r.studyStrokes).padStart(5)} ${(r.tokensIn / 1000).toFixed(1).padStart(6)} ${(r.tokensOut / 1000).toFixed(1).padStart(6)} ${String(r.seconds).padStart(4)}  ${r.error ?? ""}`,
  );
}
