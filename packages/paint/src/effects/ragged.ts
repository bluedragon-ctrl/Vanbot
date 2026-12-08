import type { MediumParams } from "../media.js";
import { valueNoise1D } from "../noise.js";
import type { SanitizedStroke } from "../schema.js";
import { clamp01, smoothstep } from "../util.js";
import type { EffectStamp } from "./stamps.js";

/**
 * Ragged ends: where the brush touches down and lifts off inside the canvas,
 * every row across the path stops a seeded distance short of the tip outline
 * and fades out, so ends fray like real bristles.
 */

/** Ragged end of a stroke, in the frame of its first or last stamp. */
export interface RaggedEnd {
  x: number;
  y: number;
  /** Outward unit vector along the path. */
  fx: number;
  fy: number;
  /** Rows across the path, -rows..rows px. */
  rows: number;
  /** Per row: where the paint stops (px along fx from the stamp centre), and the fade length; NaN = untouched row. */
  cut: Float32Array;
  fade: Float32Array;
  /** Smallest cut - fade: pixels behind it are untouched. */
  minX: number;
}

/**
 * Distance from (0, u) along the outward direction to the tip outline (in the
 * stamp's frame), or NaN where the row misses the tip.
 */
function tipExit(stroke: SanitizedStroke, width: number, fx: number, fy: number, u: number): number {
  const th = (stroke.angle * Math.PI) / 180;
  const c = Math.cos(th);
  const s = Math.sin(th);
  const hw = Math.max(0.5, width / 2);
  const hh = Math.max(0.5, (width * (stroke.shape === "flat" || stroke.shape === "ellipse" ? stroke.aspect : 1)) / 2);
  // Ray origin u·(-fy, fx) and direction (fx, fy), rotated into the tip frame.
  const ox = -fy * u * c + fx * u * s;
  const oy = fy * u * s + fx * u * c;
  const vx = fx * c + fy * s;
  const vy = -fx * s + fy * c;
  if (stroke.shape === "round" || stroke.shape === "ellipse") {
    const a = (vx * vx) / (hw * hw) + (vy * vy) / (hh * hh);
    const b = 2 * ((ox * vx) / (hw * hw) + (oy * vy) / (hh * hh));
    const cc = (ox * ox) / (hw * hw) + (oy * oy) / (hh * hh) - 1;
    const disc = b * b - 4 * a * cc;
    if (disc < 0 || a <= 0) return NaN;
    return (-b + Math.sqrt(disc)) / (2 * a);
  }
  let t0 = -Infinity;
  let t1 = Infinity;
  for (const [o, v, h] of [[ox, vx, hw], [oy, vy, hh]] as const) {
    if (Math.abs(v) < 1e-9) {
      if (Math.abs(o) > h) return NaN;
    } else {
      const ta = (-h - o) / v;
      const tb = (h - o) / v;
      t0 = Math.max(t0, Math.min(ta, tb));
      t1 = Math.min(t1, Math.max(ta, tb));
    }
  }
  return t0 <= t1 ? t1 : NaN;
}

export function raggedEnd(stroke: SanitizedStroke, st: EffectStamp, outward: 1 | -1, P: MediumParams, seed: number): RaggedEnd | null {
  const D = st.ragged ?? 0;
  if (!(D >= 0.75)) return null;
  const fx = outward * Math.cos(st.dir);
  const fy = outward * Math.sin(st.dir);
  const rows = Math.ceil(st.across / 2);
  const cut = new Float32Array(2 * rows + 1);
  const fade = new Float32Array(2 * rows + 1);
  // Bristle-sized variation for bristly media, broad lobes for washes.
  const count = Math.max(4, Math.round(Math.max(1, P.bristles) * Math.sqrt(Math.max(1, st.width) / 30)));
  // Touch-down leaves a blobbier edge than the lift-off.
  const fq = (P.bristleContrast >= 0.12 ? count / st.width : 3 / st.width) * (outward > 0 ? 1 : 0.45);
  const sd = seed + (outward > 0 ? 7001 : 7919);
  let minX = Infinity;
  for (let j = -rows; j <= rows; j++) {
    const e = tipExit(stroke, st.width, fx, fy, j);
    const idx = j + rows;
    if (!Number.isFinite(e)) {
      cut[idx] = NaN;
      continue;
    }
    // Mostly shallow, a few bristles stop much earlier.
    const n = 0.65 * valueNoise1D(j * fq, sd) + 0.35 * valueNoise1D(j * fq * 2.7, sd + 1);
    const bite = D * Math.pow(clamp01(n), 1.4);
    cut[idx] = e - bite;
    fade[idx] = 1.5 + D * (0.25 + 0.5 * valueNoise1D(j * fq * 1.9, sd + 2));
    minX = Math.min(minX, cut[idx] - fade[idx]);
  }
  if (!Number.isFinite(minX)) return null;
  return { x: st.x, y: st.y, fx, fy, rows, cut, fade, minX };
}

/** Paint left at (gx, gy) by a ragged end, 0..1. */
export function raggedKeep(r: RaggedEnd, gx: number, gy: number): number {
  const dx = gx - r.x;
  const dy = gy - r.y;
  const x = dx * r.fx + dy * r.fy;
  if (x <= r.minX) return 1;
  const u = -dx * r.fy + dy * r.fx + r.rows;
  if (u < 0 || u > 2 * r.rows) return 1;
  const j = Math.min(2 * r.rows - 1, Math.floor(u));
  const t = u - j;
  const c0 = r.cut[j];
  const c1 = r.cut[j + 1];
  let cut: number;
  let fade: number;
  if (Number.isNaN(c0) && Number.isNaN(c1)) return 1;
  else if (Number.isNaN(c0)) {
    cut = c1;
    fade = r.fade[j + 1];
  } else if (Number.isNaN(c1)) {
    cut = c0;
    fade = r.fade[j];
  } else {
    cut = c0 + (c1 - c0) * t;
    fade = r.fade[j] + (r.fade[j + 1] - r.fade[j]) * t;
  }
  return smoothstep((cut - x) / fade);
}
