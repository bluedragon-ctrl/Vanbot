import type { Context2DLike, CanvasLike, ImageDataLike } from "../canvas-types.js";
import type { MediumParams } from "../media.js";
import { stampRects } from "../mask.js";
import type { SanitizedStroke } from "../schema.js";
import { compositeLayer, paintLayer, type PaintedLayer } from "./layer.js";
import type { EffectStamp, TexturedRenderDeps } from "./types.js";

/**
 * Animation frames (progress < 1): the finished stroke is painted once and
 * cached, and each frame reveals it through the coverage of the stamps so far
 * (drawn incrementally at reduced resolution, dilated by the layer's pad so
 * spread and bleed show too). Everything behind the moving front already looks
 * as it will when the stroke is done, and a frame costs little more than
 * compositing the layer, however big the brush.
 */
export function revealFrame(
  ctx: Context2DLike,
  stroke: SanitizedStroke,
  P: MediumParams,
  all: EffectStamp[],
  n: number,
  seed: number,
  deps: TexturedRenderDeps,
) {
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  const rc = deps.reveal!(stroke, W, H, true)!;
  if (rc.full === undefined) rc.full = paintLayer(W, H, stroke, all.length, all, P, seed, deps);
  const L = rc.full;
  if (!L) return;
  const f = deps.factory;
  if (!rc.pre) {
    const rs = Math.max(1, deps.scale ?? 1);
    const sw = Math.ceil(L.bw / rs);
    const sh = Math.ceil(L.bh / rs);
    const rects = stampRects(all, all.length, deps.tip).map((r) => ({
      x: (r.x - L.pad - L.bx) / rs,
      y: (r.y - L.pad - L.by) / rs,
      w: (r.w + 2 * L.pad) / rs,
      h: (r.h + 2 * L.pad) / rs,
    }));
    const mk = () => {
      const c = f(sw, sh);
      const x = c.getContext("2d");
      if (!x) throw new Error("canvas factory returned a canvas without a 2d context");
      x.fillStyle = "#000000";
      x.fillRect(0, 0, sw, sh);
      x.imageSmoothingEnabled = true;
      x.globalCompositeOperation = "lighten";
      return { c, x };
    };
    const full = mk();
    for (const r of rects) full.x.drawImage(deps.tip.canvas, r.x, r.y, r.w, r.h);
    const fullMask = full.x.getImageData(0, 0, sw, sh).data;
    const pre = mk();
    const ratio = f(sw, sh);
    const ratioCtx = ratio.getContext("2d")!;
    const frame = f(L.bw, L.bh);
    const frameCtx = frame.getContext("2d")!;
    frameCtx.imageSmoothingEnabled = true;
    rc.pre = { rs, sw, sh, rects, fullMask, pre: pre.c, preCtx: pre.x, drawn: 0, ratio, ratioCtx, ratioImg: ratioCtx.createImageData(sw, sh), frame, frameCtx };
  }
  const R = rc.pre;
  if (n < R.drawn) {
    R.preCtx.globalCompositeOperation = "source-over";
    R.preCtx.fillRect(0, 0, R.sw, R.sh);
    R.preCtx.globalCompositeOperation = "lighten";
    R.drawn = 0;
  }
  for (let i = R.drawn; i < n; i++) {
    const r = R.rects[i];
    R.preCtx.drawImage(deps.tip.canvas, r.x, r.y, r.w, r.h);
  }
  R.drawn = n;
  // Reveal = prefix coverage / full coverage (1 wherever the stroke has no paint, so its edges stay sharp).
  const pd = R.preCtx.getImageData(0, 0, R.sw, R.sh).data;
  const rd = R.ratioImg.data;
  const fm = R.fullMask;
  for (let i = 0; i < pd.length; i += 4) {
    const fv = fm[i];
    rd[i + 3] = fv === 0 ? 255 : Math.min(255, Math.round((255 * pd[i]) / fv));
  }
  R.ratioCtx.putImageData(R.ratioImg, 0, 0);
  const fc = R.frameCtx;
  fc.globalCompositeOperation = "copy";
  fc.drawImage(L.layer, 0, 0, L.bw, L.bh);
  fc.globalCompositeOperation = "destination-in";
  fc.drawImage(R.ratio, 0, 0, R.sw * R.rs, R.sh * R.rs);
  fc.globalCompositeOperation = "source-over";
  compositeLayer(ctx, stroke, P, R.frame, L);
}

/** Per-stroke animation cache (see revealFrame); owned by the renderer. */
export interface RevealCache {
  full?: PaintedLayer | null;
  pre?: {
    rs: number;
    sw: number;
    sh: number;
    rects: { x: number; y: number; w: number; h: number }[];
    fullMask: Uint8ClampedArray;
    pre: CanvasLike;
    preCtx: Context2DLike;
    drawn: number;
    ratio: CanvasLike;
    ratioCtx: Context2DLike;
    ratioImg: ImageDataLike;
    frame: CanvasLike;
    frameCtx: Context2DLike;
  };
}
