import type { CanvasFactory, CanvasLike } from "../canvas-types.js";
import { textureScale, type MediumParams } from "../media.js";
import { mulberry32, valueNoise1D } from "../noise.js";
import type { SanitizedStroke } from "../schema.js";
import { clamp01, smoothstep } from "../util.js";
import type { EffectStamp } from "./stamps.js";

/** Dryness levels (column groups of the bristle texture). */
export const DRY_LEVELS = 32;
/**
 * Texture columns per level. Alpha ramps up over the first and down over the
 * last columns, so consecutive strips (which overlap) blend instead of
 * stepping from one dryness level to the next.
 */
const LEVEL_ALPHA = [0, 0.45, 1, 1, 1, 1, 0.45, 0];
export const LEVEL_COLS = LEVEL_ALPHA.length;

/** Paint density (channel R) where no bristle strip covers a pixel of the bristle layer. */
export const NEUTRAL_DENSITY = 0.85;

/**
 * Bristle texture of a stroke: DRY_LEVELS groups of LEVEL_COLS columns,
 * each a 1D profile across the brush (rows), drawn stretched along the path.
 */
export function renderBristleTexture(factory: CanvasFactory, stroke: SanitizedStroke, P: MediumParams, seed: number): CanvasLike {
  // DRY_LEVELS groups of LEVEL_COLS columns, one per dryness level.
  const ts = textureScale(stroke.texture);
  const w0 = Math.max(stroke.width, stroke.widthEnd);
  const N = Math.min(512, Math.max(16, Math.ceil(1.7 * w0)));
  const count = Math.max(4, Math.round(Math.max(1, P.bristles) * Math.sqrt(Math.max(1, w0) / 30)));
  const rng = mulberry32(seed ^ 0x9e3779b9);

  // Bristle density p(u), u across the strip in [-0.85, 0.85] brush widths.
  const p = new Float32Array(N);
  const span = 1.7;
  for (let k = 0; k < count * 1.3; k++) {
    const c = (rng() * 2 - 1) * 0.62;
    const hw = ((0.45 + 0.75 * rng()) * 1.6) / count; // neighbours overlap; gaps are occasional
    const v = 0.5 + 0.5 * rng();
    for (let j = 0; j < N; j++) {
      const uu = ((j + 0.5) / N - 0.5) * span;
      const q = (uu - c) / hw;
      if (q > -1 && q < 1) {
        const b = 1 - q * q;
        p[j] += v * b * b;
      }
    }
  }
  // Normalize so the densest bristles reach 1 (gaps open from the sparse ones).
  let pmax = 0;
  for (let j = 0; j < N; j++) pmax = Math.max(pmax, p[j]);
  for (let j = 0; j < N; j++) p[j] = clamp01(p[j] / (0.8 * (pmax || 1)));
  // A single dab (no path) is pressed, not dragged: much weaker streaks.
  const dab = stroke.segments.length === 0 ? 0.2 : 1;
  const contrast = Math.min(0.95, P.bristleContrast * ts * dab);
  const canvas = factory(DRY_LEVELS * LEVEL_COLS, N);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas factory returned a canvas without a 2d context");
  const img = ctx.createImageData(DRY_LEVELS * LEVEL_COLS, N);
  const d = img.data;
  const rowW = DRY_LEVELS * LEVEL_COLS;
  for (let j = 0; j < N; j++) {
    const uu = ((j + 0.5) / N - 0.5) * span;
    // Fewer bristles towards the sides of the brush.
    const side = 1 - 0.35 * smoothstep((Math.abs(uu) - 0.3) / 0.25);
    const pj = clamp01(p[j]) * side;
    // Most bristles lay down full paint (an opaque stroke must still cover);
    // only the sparse ones leave thinner streaks.
    const base = 1 - contrast * (1 - smoothstep(pj / 0.55));
    const g = smoothstep((valueNoise1D(uu * count * 0.35, seed + 5) - 0.42) / 0.2);
    const b = 0.5 + (valueNoise1D(uu * count * 0.8, seed + 6) - 0.5) * dab;
    for (let lv = 0; lv < DRY_LEVELS; lv++) {
      const dry = lv / (DRY_LEVELS - 1);
      // Dry brush: only the densest bristles still leave paint.
      const theta = 1.2 * dry - 0.25;
      const gate = smoothstep((pj - theta) / 0.2);
      const r = base * gate * (1 - 0.3 * dry);
      for (let cc = 0; cc < LEVEL_COLS; cc++) {
        const i = (j * rowW + lv * LEVEL_COLS + cc) * 4;
        d[i] = Math.round(r * 255);
        d[i + 1] = Math.round(g * 255);
        d[i + 2] = Math.round(b * 255);
        d[i + 3] = Math.round(LEVEL_ALPHA[cc] * 255);
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * The bristle layer of a stroke (bw×bh, read back as RGBA; channels as in
 * renderBristleTexture): at each of the first n stamps a strip of the texture
 * `tex` rotated to the path, the latest stamp on top.
 */
export function paintBristles(
  factory: CanvasFactory,
  tex: CanvasLike,
  all: readonly EffectStamp[],
  n: number,
  box: { bx: number; by: number; bw: number; bh: number },
  scale: number,
  w0: number,
  P: MediumParams,
): Uint8ClampedArray {
  const { bx, by, bw, bh } = box;
  // Big brushes: drawn at reduced resolution too, but never coarser than
  // ~2.5 px per bristle (bristles are about sqrt(30 w) / P.bristles px wide).
  const bristleW = Math.sqrt(30 * w0) / Math.max(1, P.bristles);
  const bs = Math.max(1, Math.min(scale, Math.floor(bristleW / 2.5)));
  const bsw = Math.ceil(bw / bs);
  const bsh = Math.ceil(bh / bs);
  const blayer = factory(bsw, bsh);
  const bctx = blayer.getContext("2d");
  if (!bctx) throw new Error("canvas factory returned a canvas without a 2d context");
  bctx.imageSmoothingEnabled = true;
  const texH = tex.height;
  for (let i = 0; i < n; i++) {
    const s = all[i];
    const across = s.across;
    const c = Math.cos(s.dir) / bs;
    const sn = Math.sin(s.dir) / bs;
    bctx.setTransform(c, sn, -sn, c, (s.x - bx) / bs, (s.y - by) / bs);
    const col = s.level * LEVEL_COLS;
    // Caps (first / last stamp, sharp turns): an opaque extension, then the feathered strip.
    if (s.back > s.half) bctx.drawImage(tex, col + 2, 0, LEVEL_COLS - 4, texH, -s.back, -across / 2, s.back, across);
    if (s.ahead > s.half) bctx.drawImage(tex, col + 2, 0, LEVEL_COLS - 4, texH, 0, -across / 2, s.ahead, across);
    bctx.drawImage(tex, col, 0, LEVEL_COLS, texH, -s.half, -across / 2, 2 * s.half, across);
  }
  bctx.setTransform(1, 0, 0, 1, 0, 0);
  if (bs > 1) {
    const full = factory(bw, bh);
    const fctx = full.getContext("2d");
    if (!fctx) throw new Error("canvas factory returned a canvas without a 2d context");
    fctx.imageSmoothingEnabled = true;
    fctx.drawImage(blayer, 0, 0, bsw * bs, bsh * bs);
    return fctx.getImageData(0, 0, bw, bh).data;
  }
  return bctx.getImageData(0, 0, bw, bh).data;
}
