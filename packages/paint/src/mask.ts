import type { CanvasFactory, CanvasLike, Context2DLike, ImageDataLike } from "./canvas-types.js";
import type { SanitizedStroke } from "./schema.js";

/**
 * Coverage mask of a stroke's stamps, for both brush engines.
 *
 * Every stamp of a big brush touches a huge area (a 1000 px wash has ~60
 * stamps of a million pixels each), so big brushes are stamped at reduced
 * resolution (1/scale) and the mask is scaled up bilinearly. Their edges are
 * soft or long and straight, so this is hard to see; a hard edge, which the
 * upscale would blur over `scale` px, is sharpened back to ~1 px.
 */

export interface StampRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Rectangles (canvas px) of the first n stamps, each the tip mask scaled from
 * its reference brush width `tip.size` to the stamp's width.
 */
export function stampRects(
  stamps: readonly { x: number; y: number; width: number }[],
  n: number,
  tip: { canvas: CanvasLike; size: number },
): StampRect[] {
  const rects: StampRect[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const s = stamps[i];
    const k = s.width / tip.size;
    const w = tip.canvas.width * k;
    const h = tip.canvas.height * k;
    rects[i] = { x: s.x - w / 2, y: s.y - h / 2, w, h };
  }
  return rects;
}

/** Smaller tip dimension (px) of the thinnest end of the stroke. */
function minTipSize(s: Pick<SanitizedStroke, "width" | "widthEnd" | "shape" | "aspect">): number {
  const a = s.shape === "flat" || s.shape === "ellipse" ? s.aspect : 1;
  return Math.min(s.width, s.widthEnd) * a;
}

/** Mask resolution divisor for a stroke: 1 (full) up to 4, by its smallest tip dimension. */
export function maskScale(s: Pick<SanitizedStroke, "width" | "widthEnd" | "shape" | "aspect">): number {
  return Math.max(1, Math.min(4, Math.floor(minTipSize(s) / 64)));
}

/**
 * Draw the stamps (full-resolution rects, already relative to the layer) with
 * `lighten` on black: max coverage. Returns the layer (bw×bh, the mask as grey)
 * and its pixels.
 */
export function renderCoverage(
  factory: CanvasFactory,
  tip: CanvasLike,
  rects: StampRect[],
  bw: number,
  bh: number,
  scale: number,
  stroke: Pick<SanitizedStroke, "width" | "widthEnd" | "shape" | "aspect" | "hardness">,
): { layer: CanvasLike; ctx: Context2DLike; img: ImageDataLike } {
  const layer = factory(bw, bh);
  const ctx = layer.getContext("2d");
  if (!ctx) throw new Error("canvas factory returned a canvas without a 2d context");
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, bw, bh);
  ctx.imageSmoothingEnabled = true;
  if (scale <= 1) {
    ctx.globalCompositeOperation = "lighten";
    for (const r of rects) ctx.drawImage(tip, r.x, r.y, r.w, r.h);
    ctx.globalCompositeOperation = "source-over";
    return { layer, ctx, img: ctx.getImageData(0, 0, bw, bh) };
  }
  const sw = Math.ceil(bw / scale);
  const sh = Math.ceil(bh / scale);
  const small = factory(sw, sh);
  const sctx = small.getContext("2d");
  if (!sctx) throw new Error("canvas factory returned a canvas without a 2d context");
  sctx.fillStyle = "#000000";
  sctx.fillRect(0, 0, sw, sh);
  sctx.imageSmoothingEnabled = true;
  sctx.globalCompositeOperation = "lighten";
  for (const r of rects) sctx.drawImage(tip, r.x / scale, r.y / scale, r.w / scale, r.h / scale);
  ctx.drawImage(small, 0, 0, sw * scale, sh * scale);
  const img = ctx.getImageData(0, 0, bw, bh);
  // Width of the tip's soft falloff, px; below ~scale px the upscale blurs it.
  const soft = ((1 - stroke.hardness) * minTipSize(stroke)) / 2;
  const gain = scale / Math.max(1, soft);
  if (gain > 1) {
    const lut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) lut[v] = Math.round(Math.min(1, Math.max(0, (v / 255 - 0.5) * gain + 0.5)) * 255);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = lut[d[i]];
  }
  return { layer, ctx, img };
}
