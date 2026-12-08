import { textureScale, type MediumParams } from "../media.js";
import type { SanitizedStroke } from "../schema.js";
import { clamp01 } from "../util.js";
import { NEUTRAL_DENSITY } from "./bristles.js";

/**
 * Impasto: thick paint catches the light. A height field (coverage × bristle
 * density + lumps) is shaded by its slope towards a light in the upper left.
 */

/** Shading per unit of paint-surface slope. */
const IMPASTO_GAIN = 3;

/** Impasto strength of a stroke; big brushes (background washes) lay paint thin. 0 = none. */
export function impastoStrength(stroke: SanitizedStroke, P: MediumParams): number {
  if (!(P.impasto > 0)) return 0;
  const w0 = Math.max(stroke.width, stroke.widthEnd);
  return P.impasto * textureScale(stroke.texture) * (0.4 + 0.6 * clamp01(stroke.load)) * clamp01(1.5 - w0 / 200);
}

/**
 * Height of the paint surface (bw×bh) from the coverage mask `cov` and the
 * bristle layer `bri` (both RGBA), plus lumps from the `mid` noise tile
 * (256×256, offset by the stroke's ox / oy, fixed to canvas coordinates).
 */
export function impastoHeight(
  cov: Uint8ClampedArray,
  bri: Uint8ClampedArray,
  box: { bx: number; by: number; bw: number; bh: number },
  mid: Float32Array,
  ox: number,
  oy: number,
): Float32Array {
  const { bx, by, bw, bh } = box;
  const height = new Float32Array(bw * bh);
  for (let py = 0; py < bh; py++) {
    const rowF = ((by + py + oy) & 255) * 256;
    for (let px = 0; px < bw; px++) {
      const i = py * bw + px;
      const c = cov[i * 4];
      if (c === 0) continue;
      const ba = bri[i * 4 + 3] / 255;
      const R = (bri[i * 4] / 255) * ba + NEUTRAL_DENSITY * (1 - ba);
      const lump = mid[rowF + ((bx + px + ox + 61) & 255)];
      height[i] = (c / 255) * (0.35 + 0.65 * R * R + 0.25 * lump);
    }
  }
  return height;
}

/**
 * Light on the paint surface at (px, py), from its slope over ±2 px:
 * > 0 lightens, < 0 darkens (see `shade`).
 */
export function impastoLight(height: Float32Array, bw: number, bh: number, px: number, py: number, imp: number): number {
  const j = py * bw + px;
  const xa = px > 1 ? j - 2 : j - px;
  const xb = px < bw - 2 ? j + 2 : j + (bw - 1 - px);
  const ya = py > 1 ? j - 2 * bw : j - py * bw;
  const yb = py < bh - 2 ? j + 2 * bw : j + (bh - 1 - py) * bw;
  const sx = (height[xb] - height[xa]) / Math.max(1, (xb - xa) | 0);
  const sy = (height[yb] - height[ya]) / Math.max(1, ((yb - ya) / bw) | 0);
  return imp * IMPASTO_GAIN * (0.6 * sx + 0.8 * sy);
}
