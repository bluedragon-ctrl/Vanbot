/**
 * Headless renderer: renders stroke files with the real brush engine
 * (@vanbot/shared) in Node, without a browser or the API.
 *
 * Usage: npm run render -- <outPrefix> <strokes1.json> [strokes2.json ...]
 * Each file is a stroke array, a paint tool input ({ plan, strokes, done })
 * or a saved log ({ strokes }). Files are painted in order on one canvas.
 * Writes <outPrefix>.png (clean) and <outPrefix>-grid.png (with the 100 px
 * grid, i.e. what Claude sees).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
import { fillBackground, renderStrokes, sanitizeStrokes, type CanvasFactory } from "@vanbot/shared";

const W = Number(process.env.CANVAS_WIDTH ?? 1024);
const H = Number(process.env.CANVAS_HEIGHT ?? 1024);
const BG = process.env.BACKGROUND_COLOR ?? "#ffffff";
const factory = ((w: number, h: number) => createCanvas(w, h)) as unknown as CanvasFactory;

const [out, ...files] = process.argv.slice(2);
if (!out || files.length === 0) {
  console.error("usage: render-strokes <outPrefix> <strokes.json> [...]");
  process.exit(1);
}
const canvas = createCanvas(W, H);
const ctx = canvas.getContext("2d");
fillBackground(ctx as never, BG);
for (const f of files) {
  let raw = JSON.parse(readFileSync(f, "utf8"));
  if (!Array.isArray(raw)) raw = raw.strokes;
  const r = sanitizeStrokes(raw, { canvasWidth: W, canvasHeight: H });
  console.log(`${f}: ${r.strokes.length} strokes, dropped ${r.dropped}`);
  renderStrokes(ctx as never, r.strokes, factory);
}
writeFileSync(`${out}.png`, canvas.toBuffer("image/png"));

const g = createCanvas(W, H);
const gc = g.getContext("2d");
gc.drawImage(canvas, 0, 0);
gc.lineWidth = 1;
gc.strokeStyle = "rgba(128,128,128,0.35)";
gc.beginPath();
for (let x = 100; x < W; x += 100) { gc.moveTo(x + 0.5, 0); gc.lineTo(x + 0.5, H); }
for (let y = 100; y < H; y += 100) { gc.moveTo(0, y + 0.5); gc.lineTo(W, y + 0.5); }
gc.stroke();
gc.font = "11px sans-serif";
gc.textBaseline = "top";
gc.fillStyle = "rgba(90,90,90,0.75)";
for (let x = 100; x < W; x += 100) gc.fillText(String(x), x + 3, 3);
for (let y = 100; y < H; y += 100) gc.fillText(String(y), 3, y + 3);
writeFileSync(`${out}-grid.png`, g.toBuffer("image/png"));
