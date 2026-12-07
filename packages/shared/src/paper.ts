import { makeNoiseTile } from "./noise.js";

/**
 * Paper surfaces. The paper is fixed to canvas coordinates (every stroke on
 * the canvas sees the same tooth). It shows only through paint: grain, the
 * gaps of a dry brush and the granulation of watercolor pigment. The
 * background stays a flat colour.
 */
export const PAPERS = ["smooth", "cold", "rough"] as const;
export type Paper = (typeof PAPERS)[number];

export interface PaperParams {
  description: string;
  /** Multiplier for the medium's grain. */
  grain: number;
  /** How much a dry brush skips the valleys of the paper (bristle gaps), 0..1. */
  tooth: number;
  /** Multiplier for watercolor granulation. */
  granulation: number;
}

export const PAPER_PARAMS: Record<Paper, PaperParams> = {
  smooth: { description: "smooth (hot-pressed) paper, fine even grain", grain: 1, tooth: 0, granulation: 1 },
  cold: { description: "cold-pressed paper, visible tooth", grain: 0.9, tooth: 0.3, granulation: 1.3 },
  rough: { description: "rough paper, coarse tooth that breaks up dry strokes", grain: 1.2, tooth: 0.7, granulation: 1.6 },
};

export const DEFAULT_PAPER: Paper = "smooth";

export function isPaper(v: unknown): v is Paper {
  return typeof v === "string" && (PAPERS as readonly string[]).includes(v);
}

/** Size of a paper tile (power of two); sample with `tile[(y & 511) * 512 + (x & 511)]`. */
export const PAPER_TILE = 512;

const cache = new Map<Paper, Float32Array>();

/**
 * Depth of the paper's valleys, 0 (peak) .. 1 (deepest), as a seamless tile.
 * `smooth` has none: the media keep their own fine grain on it.
 */
export function paperTile(paper: Paper): Float32Array | null {
  if (paper === "smooth") return null;
  let t = cache.get(paper);
  if (t) return t;
  const S = PAPER_TILE;
  // Cold press: rounded bumps of a few px with finer tooth on them. Rough:
  // bigger, sharper hills.
  const big = paper === "rough" ? makeNoiseTile(S, 9, 4051, 3) : makeNoiseTile(S, 5, 4051, 2);
  const fine = makeNoiseTile(S, 2, 4057, 1);
  const wf = paper === "rough" ? 0.25 : 0.35;
  const k = paper === "rough" ? 2.4 : 1.8;
  t = new Float32Array(S * S);
  for (let i = 0; i < t.length; i++) {
    // Stretch the contrast (value noise clusters around 0.5) and turn
    // heights into valley depth.
    const h = (1 - wf) * big[i] + wf * fine[i];
    const v = 0.5 - (h - 0.5) * k;
    const c = v < 0 ? 0 : v > 1 ? 1 : v;
    t[i] = c * c * (3 - 2 * c);
  }
  cache.set(paper, t);
  return t;
}
