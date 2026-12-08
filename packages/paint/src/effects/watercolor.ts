import { noiseTile } from "../noise.js";
import { parseHex, smoothstep } from "../util.js";

/** Watercolor helpers: pigment density, the wandering edge, Chinese white and the wetness of the paper. */

/** Pigment density range and resolution of the density table. */
export const RHO_MIN = 0.3;
export const RHO_MAX = 4.3;
export const RHO_STEPS = 64;
let rhoT: Float32Array | null = null;
/** 255·(v/255)^ρ for ρ = RHO_MIN + row / RHO_STEPS, v = 0..255 (row-major, 256 per row). */
export function rhoTable(): Float32Array {
  if (rhoT) return rhoT;
  const rows = Math.round((RHO_MAX - RHO_MIN) * RHO_STEPS) + 1;
  rhoT = new Float32Array(rows * 256);
  for (let k = 0; k < rows; k++) {
    const rho = RHO_MIN + k / RHO_STEPS;
    for (let v = 0; v < 256; v++) rhoT[k * 256 + v] = 255 * Math.pow(v / 255, rho);
  }
  return rhoT;
}

/** Displacement field for the wandering watercolor edge (x and y), values 0..1. */
export const spreadTiles = () => ({ sx: noiseTile(512, 40, 101, 3), sy: noiseTile(512, 40, 103, 3) });

/**
 * Share of a multiply stroke painted as opaque body colour: only near-white,
 * unsaturated paint (Chinese white) covers what is under it.
 */
export function whiteCover(color: string): number {
  const [r, g, b] = parseHex(color);
  return 0.85 * smoothstep((Math.min(r, g, b) / 255 - 0.8) / 0.15);
}

/**
 * Where the paper is still wet in the current step (canvas-sized, 0..255).
 * Watercolor strokes and wet strokes wet it; the caller dries it between
 * steps (BrushRenderer.dry).
 */
export interface WetMap {
  width: number;
  height: number;
  data: Uint8Array;
  /** Bumped whenever the map changes (cached frames depend on it). */
  version?: number;
}
