import { textureScale, type Medium } from "./media.js";
import type { SanitizedStroke } from "./schema.js";
import { clamp01 } from "./util.js";

/**
 * The paint surface of a canvas: how thick the paint lies at every pixel.
 *
 * Every finished stroke adds its body (thick oil a lot, a glaze nothing) and
 * covers part of what was below (opaque paint flattens the old relief under
 * it, a glaze follows it). The map does not change the painted pixels; it is
 * read by the finishing pass (finish.ts), which lights the whole surface at
 * once, so stacked strokes build ridges and thick edges cast small shadows.
 * The per-stroke impasto shading still gives each stroke its bristle relief.
 */
export interface SurfaceMap {
  width: number;
  height: number;
  /** Paint height per pixel (0 = bare ground; ~1 = one thick oil stroke). */
  data: Float32Array;
}

/** Body (height of a full-strength mark) and how much it flattens what is below, per medium. */
export const SURFACE_BODY: Record<Medium, { body: number; cover: number }> = {
  oil: { body: 1, cover: 0.8 },
  dry: { body: 0.5, cover: 0.75 },
  pastel: { body: 0.22, cover: 0.6 },
  charcoal: { body: 0.06, cover: 0.25 },
  pencil: { body: 0.03, cover: 0.15 },
  ink: { body: 0, cover: 0.05 },
  watercolor: { body: 0, cover: 0 },
  // Flat paint (and the eraser, which sanitizes to digital background paint).
  digital: { body: 0, cover: 1 },
};

export function createSurface(width: number, height: number): SurfaceMap {
  return { width, height, data: new Float32Array(width * height) };
}

export function cloneSurface(s: SurfaceMap): SurfaceMap {
  return { width: s.width, height: s.height, data: s.data.slice() };
}

/** Body of a stroke: its medium's, scaled by texture and load; wide brushes lay paint thin. */
export function strokeBody(stroke: SanitizedStroke): number {
  const m = SURFACE_BODY[stroke.medium] ?? SURFACE_BODY.digital;
  if (!(m.body > 0)) return 0;
  const w0 = Math.max(stroke.width, stroke.widthEnd);
  const thin = 0.25 + 0.75 * clamp01(1.5 - w0 / 200);
  return m.body * (0.35 + 0.65 * Math.min(1, textureScale(stroke.texture))) * (0.5 + 0.5 * clamp01(stroke.load)) * thin;
}

/**
 * Add a finished stroke to the surface. `rgba` is the stroke's layer
 * (bw×bh RGBA at (bx, by)); its alpha × the stroke's opacity is how much
 * paint lands on each pixel.
 */
export function commitSurface(
  map: SurfaceMap,
  stroke: SanitizedStroke,
  rgba: Uint8ClampedArray,
  b: { bx: number; by: number; bw: number; bh: number },
): void {
  const m = SURFACE_BODY[stroke.medium] ?? SURFACE_BODY.digital;
  const body = strokeBody(stroke);
  const cover = m.cover;
  if (!(body > 0) && !(cover > 0)) return;
  const { bx, by, bw, bh } = b;
  const W = map.width;
  const H = map.height;
  const op = stroke.opacity / 255;
  const d = map.data;
  for (let py = 0; py < bh; py++) {
    const gy = by + py;
    if (gy < 0 || gy >= H) continue;
    for (let px = 0; px < bw; px++) {
      const gx = bx + px;
      if (gx < 0 || gx >= W) continue;
      const a = rgba[(py * bw + px) * 4 + 3] * op;
      if (a <= 0) continue;
      const j = gy * W + gx;
      d[j] = d[j] * (1 - a * cover) + a * body;
    }
  }
}
