/**
 * Headless renderer: renders stroke files with the real brush engine
 * (@vanbot/shared) in Node, without a browser or the API.
 *
 * Usage: npm run render -- [options] <outPrefix> <strokes1.json> [strokes2.json ...]
 * Options (defaults for strokes that do not set the field themselves, like the
 * server's resolution): --style <id> (the persona's medium and texture),
 * --medium <name>, --texture <0..1>, --load <0..1>, --paper <smooth|cold|rough>.
 * --force-medium <name> overrides the medium of every stroke.
 * --master <id> reads master strokes ({ brush, tone, ... }) and paints on the master's paper.
 * Each file is a stroke array, a paint tool input ({ plan, strokes, done })
 * or a saved log ({ strokes }). Files are painted in order on one canvas.
 * Writes <outPrefix>.png (clean) and <outPrefix>-grid.png (with the 100 px
 * grid, i.e. what Claude sees).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
import { parseArgs } from "node:util";
import { expandMasterStroke, fillBackground, findMaster, findStyle, isMedium, isPaper, paintingMaterials, type Paper, renderStrokes, sanitizeStrokes, type CanvasFactory, type Medium } from "@vanbot/shared";

const W = Number(process.env.CANVAS_WIDTH ?? 1024);
const H = Number(process.env.CANVAS_HEIGHT ?? 1024);
let BG = process.env.BACKGROUND_COLOR ?? "#ffffff";
const factory = ((w: number, h: number) => createCanvas(w, h)) as unknown as CanvasFactory;

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    style: { type: "string" },
    medium: { type: "string" },
    "force-medium": { type: "string" },
    texture: { type: "string" },
    load: { type: "string" },
    paper: { type: "string" },
    master: { type: "string" },
  },
});
const [out, ...files] = positionals;
if (!out || files.length === 0) {
  console.error("usage: render-strokes [--style id] [--medium m] [--force-medium m] [--texture t] [--load l] [--paper p] <outPrefix> <strokes.json> [...]");
  process.exit(1);
}
const master = opt.master ? findMaster(opt.master) : undefined;
if (opt.master && !master) throw new Error(`unknown master ${opt.master}`);
if (master) BG = master.background;
const style = opt.style ? findStyle(opt.style) : undefined;
if (opt.style && !style) throw new Error(`unknown style ${opt.style}`);
for (const m of [opt.medium, opt["force-medium"]]) if (m && !isMedium(m)) throw new Error(`unknown medium ${m}`);
if (opt.paper && !isPaper(opt.paper)) throw new Error(`unknown paper ${opt.paper}`);
const materials = style ? paintingMaterials(style, opt.medium as Medium | undefined) : undefined;
const defaults = {
  medium: (opt.medium as Medium | undefined) ?? materials?.medium,
  texture: opt.texture !== undefined ? Number(opt.texture) : materials?.texture,
  load: opt.load !== undefined ? Number(opt.load) : undefined,
  paper: (opt.paper as Paper | undefined) ?? (master?.paper as Paper | undefined) ?? materials?.paper,
};
const canvas = createCanvas(W, H);
const ctx = canvas.getContext("2d");
fillBackground(ctx as never, BG);
for (const f of files) {
  let raw = JSON.parse(readFileSync(f, "utf8"));
  // A paint tool input may carry a call-level medium.
  const callMedium = !Array.isArray(raw) && isMedium(raw.medium) ? raw.medium : undefined;
  if (!Array.isArray(raw)) raw = raw.strokes;
  if (master) {
    const counts = new Map<string, number>();
    raw = raw.flatMap((s: unknown, i: number) => expandMasterStroke(master, s, (m) => console.log(`  stroke ${i + 1}: ${m}`), counts));
  }
  if (opt["force-medium"]) raw = raw.map((s: object) => ({ ...s, medium: opt["force-medium"] }));
  const r = sanitizeStrokes(raw, {
    canvasWidth: W,
    canvasHeight: H,
    background: BG,
    defaults: { ...defaults, medium: callMedium ?? defaults.medium },
  });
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
