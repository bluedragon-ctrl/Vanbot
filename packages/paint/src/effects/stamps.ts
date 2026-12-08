import { MEDIUM_PARAMS, textureScale, type MediumParams } from "../media.js";
import { fbm1D, hashString } from "../noise.js";
import { sampleStamps, stampSpacing } from "../sampling.js";
import type { SanitizedStroke } from "../schema.js";
import { clamp01, smoothstep } from "../util.js";
import { DRY_LEVELS } from "./bristles.js";

/** Effect stamps: the stroke's stamps with pressure, wobble and dryness applied. */

/** The seed of a stroke's texture pattern: a hash of its own data. */
export function strokeSeed(s: SanitizedStroke): number {
  const segs = s.segments.map((g) => [g.c1, g.c2, g.end].map((p) => (p ? `${p[0]},${p[1]}` : "")).join(" ")).join(";");
  return hashString(
    [s.shape, s.color, s.color2 ?? "", s.width, s.widthEnd, s.aspect, s.angle, s.hardness, s.start.join(","), segs, s.seed ?? 0].join("|"),
  );
}

export interface EffectStamp {
  x: number;
  y: number;
  width: number;
  /** Width of the bristle strip across the path: smooth (linear taper only), so overlapping strips line up without moiré. */
  across: number;
  /** Direction of motion, radians. */
  dir: number;
  /** Dryness level, 0 (wet) ..DRY_LEVELS-1. */
  level: number;
  /** Half length of the feathered bristle strip along the path, px. */
  half: number;
  /** Extent of the bristle cover behind / ahead of the stamp (> half at caps and sharp turns), px. */
  back: number;
  ahead: number;
  /** First / last stamp only: deepest bite of the ragged end into the tip outline, px (0 = clean end). */
  ragged?: number;
}

/** Visible area of the canvas; ends of a stroke outside it get no touch-down or lift-off. */
export interface CanvasBounds {
  width: number;
  height: number;
}

/** How far the brush tip reaches from its centre along the unit vector (ux, uy), px. */
export function tipReach(stroke: Pick<SanitizedStroke, "shape" | "aspect" | "angle">, width: number, ux: number, uy: number): number {
  const a = width / 2;
  const b = a * (stroke.shape === "round" || stroke.shape === "square" ? 1 : stroke.aspect);
  const th = (stroke.angle * Math.PI) / 180;
  const along = Math.abs(ux * Math.cos(th) + uy * Math.sin(th));
  const across = Math.abs(-ux * Math.sin(th) + uy * Math.cos(th));
  return stroke.shape === "square" || stroke.shape === "flat" ? a * along + b * across : Math.hypot(a * along, b * across);
}

/** Whether the tip at the start (or end) of the path reaches the canvas edge, moving outwards. */
function endBeyondEdge(
  stroke: SanitizedStroke,
  stamps: { x: number; y: number; width: number }[],
  atStart: boolean,
  bounds: CanvasBounds | undefined,
): boolean {
  if (!bounds || stamps.length < 2) return false;
  const p = atStart ? stamps[0] : stamps[stamps.length - 1];
  const q = atStart ? stamps[1] : stamps[stamps.length - 2];
  const dx = p.x - q.x;
  const dy = p.y - q.y;
  const n = Math.hypot(dx, dy);
  if (n < 1e-9) return false;
  // Within a pixel of the edge counts as reaching it.
  const r = tipReach(stroke, p.width, dx / n, dy / n) + 1;
  const x = p.x + (dx / n) * r;
  const y = p.y + (dy / n) * r;
  return x < 0 || y < 0 || x > bounds.width || y > bounds.height;
}

/**
 * Stamps of a stroke with all shape effects applied (pressure, blob, wobble,
 * paint amount). Every value depends only on the stamp's position along the
 * path, never on `progress`. The first stamp's bristle strip reaches back over
 * the start cap and the last one's ahead over the end cap; a sharp turn gets a
 * longer strip so the outside of the corner is covered.
 */
export function effectStamps(
  stroke: SanitizedStroke,
  P: MediumParams = MEDIUM_PARAMS[stroke.medium],
  seed = strokeSeed(stroke),
  bounds?: CanvasBounds,
): EffectStamp[] {
  const { stamps, length: L } = sampleStamps(stroke);
  // A stroke that starts or ends beyond the canvas edge carries on past it:
  // the brush touches down and lifts off off-canvas, so neither the pressure
  // ramp nor the split bristles of that end may show inside the canvas.
  // An end counts as beyond the edge when the brush tip itself reaches the
  // edge in the direction of motion, not only its centre point: a band that
  // is laid edge to edge (end point half a brush width inside the canvas)
  // must not narrow or fray just before the edge.
  const startOut = endBeyondEdge(stroke, stamps, true, bounds);
  const endOut = endBeyondEdge(stroke, stamps, false, bounds);
  const ts = textureScale(stroke.texture);
  const w0 = Math.max(stroke.width, stroke.widthEnd);
  const tipDir = ((stroke.angle + 90) * Math.PI) / 180;
  // Ramps only make sense on strokes noticeably longer than wide, and a brush
  // only runs dry over many brush widths. Big brushes hold more paint and
  // stay closed (background washes must not shred at the canvas edges).
  const rampK = clamp01(L / (3 * w0));
  const big = clamp01(1.5 - w0 / 300);
  const dryK = clamp01((L / w0 - 5) / 8) * big;
  const load = clamp01(stroke.load);

  const out: EffectStamp[] = [];
  let prevDir = NaN;
  for (let i = 0; i < stamps.length; i++) {
    const s = stamps[i];
    // Direction of motion from the neighbouring stamps.
    let dir = tipDir;
    if (stamps.length > 1) {
      const a = stamps[Math.max(0, i - 1)];
      const b = stamps[Math.min(stamps.length - 1, i + 1)];
      dir = Math.atan2(b.y - a.y, b.x - a.x);
    }

    // Pressure: press down at the start, lift off at the end.
    const tin = !startOut && P.pressureIn > 0 && L > 0 ? smoothstep(s.d / (P.pressureIn * L)) : 1;
    const tout = !endOut && P.pressureOut > 0 && L > 0 ? smoothstep((L - s.d) / (P.pressureOut * L)) : 1;
    let wf = (P.pressureInMin + (1 - P.pressureInMin) * tin) * (P.pressureOutMin + (1 - P.pressureOutMin) * tout);
    wf = 1 - rampK * (1 - wf);
    if (!startOut && P.blob > 0 && L > 0) wf *= 1 + P.blob * rampK * Math.exp(-((s.d / (0.4 * w0)) ** 2));
    // Slow wobble of width and position.
    const u = s.d / w0;
    if (P.jitterWidth > 0) wf *= 1 + P.jitterWidth * ts * (fbm1D(u / 0.7, seed + 2) - 0.5) * 2;
    let x = s.x;
    let y = s.y;
    if (P.jitterPos > 0 && L > 0) {
      const off = P.jitterPos * ts * s.width * (fbm1D(u / 1.6, seed + 1) - 0.5) * 2;
      x -= Math.sin(dir) * off;
      y += Math.cos(dir) * off;
    }
    const width = Math.max(1, s.width * wf);

    // Dryness: the brush running out of paint, plus bristles splitting a
    // little where it touches down and lifts off.
    const t = L > 0 ? s.d / L : 0;
    const dry = load >= 1 ? 0 : P.dryOut * dryK * smoothstep((t - load) / Math.max(0.05, 1 - load));
    // (Only bristly media split; a watercolor brush stays a closed wash.)
    const touch = rampK * big * (0.15 * (1 - tin) + 0.3 * (1 - tout)) * clamp01(P.bristleContrast / 0.3);
    const level = Math.round(clamp01(1 - (1 - dry) * (1 - touch)) * (DRY_LEVELS - 1));

    let turn = Math.abs(dir - prevDir);
    if (turn > Math.PI) turn = 2 * Math.PI - turn;
    prevDir = dir;
    // Strip length: 4 stamp spacings, so the opaque middle half always covers
    // the gap to the next stamp and the feathered ends overlap the neighbours.
    const half = 2 * stampSpacing(width, stroke.aspect) + 1;
    const cap = 0.85 * Math.max(width, s.width);
    const sharp = i > 0 && !(turn < 0.2);
    out.push({
      x, y, width, dir, level, half,
      across: 1.7 * s.width,
      back: i === 0 || sharp ? Math.max(half, cap) : half,
      ahead: i === stamps.length - 1 || sharp ? Math.max(half, cap) : half,
    });
  }
  // Ragged ends: only where the brush really touches down / lifts off inside
  // the canvas; huge washes and dots (single stamps) keep their outline.
  if (out.length > 1 && L > 0) {
    const k = ts * big * clamp01(L / w0);
    const cap = 0.35 * L;
    const first = out[0];
    const last = out[out.length - 1];
    if (!startOut && P.raggedStart > 0) first.ragged = Math.min(cap, P.raggedStart * k * first.width);
    if (!endOut && P.raggedEnd > 0) {
      // A drier brush frays more.
      const dryness = load >= 1 ? 0 : 1 - load;
      last.ragged = Math.min(cap, P.raggedEnd * k * (1 + 0.6 * dryness) * last.width);
    }
  }
  return out;
}
