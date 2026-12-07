/// <reference path="./bezier-js.d.ts" />
import { Bezier } from "bezier-js";
import type { Point, SanitizedSegment, SanitizedStroke } from "./schema.js";

/** A point on a path with its arc-length distance from the start. */
interface PathPoint {
  x: number;
  y: number;
  d: number;
}

export interface Stamp {
  x: number;
  y: number;
  /** Brush width at this stamp, in px. */
  width: number;
}

/**
 * Spacing between stamps for a given brush width (and tip aspect).
 *
 * Base rule: max(1, size × 0.15), where size is the tip's smaller dimension
 * (width × aspect for thin flat/ellipse tips, so they don't leave a sawtooth).
 * For big tips the spacing is capped at sqrt(0.4 × size): stamps are combined
 * with "max", and the scallops between round stamps are about
 * spacing² / (4 × size) px deep, so the cap keeps them below ~0.1 px.
 */
export function stampSpacing(width: number, aspect = 1): number {
  const size = Math.max(1, width * Math.min(1, aspect));
  return Math.max(1, Math.min(size * 0.15, Math.sqrt(0.4 * size)));
}

/**
 * Flatten a path into a dense polyline with cumulative arc lengths.
 * Curved segments use bezier-js: `length()` sizes the lookup table so that
 * consecutive LUT points are about 1px apart, which makes the polyline length
 * match the true arc length closely.
 */
export function flattenPath(start: Point, segments: SanitizedSegment[]): PathPoint[] {
  const pts: PathPoint[] = [{ x: start[0], y: start[1], d: 0 }];
  let prev = start;
  let d = 0;
  const push = (x: number, y: number) => {
    const last = pts[pts.length - 1];
    d += Math.hypot(x - last.x, y - last.y);
    pts.push({ x, y, d });
  };
  for (const seg of segments) {
    if (seg.c1 && seg.c2) {
      const curve = new Bezier(prev[0], prev[1], seg.c1[0], seg.c1[1], seg.c2[0], seg.c2[1], seg.end[0], seg.end[1]);
      const steps = Math.min(4000, Math.max(8, Math.ceil(curve.length())));
      const lut = curve.getLUT(steps);
      for (let i = 1; i < lut.length; i++) push(lut[i].x, lut[i].y);
    } else {
      push(seg.end[0], seg.end[1]);
    }
    prev = seg.end;
  }
  return pts;
}

/** Total arc length of a stroke's path. */
export function pathLength(stroke: Pick<SanitizedStroke, "start" | "segments">): number {
  const pts = flattenPath(stroke.start, stroke.segments);
  return pts[pts.length - 1].d;
}

/** A stamp with its arc-length distance `d` from the start of the path. */
export interface PathStamp extends Stamp {
  d: number;
}

/**
 * Compute the stamp positions of a stroke at even arc-length spacing
 * (see `stampSpacing`), with the brush width interpolated
 * linearly from `width` to `widthEnd` along the length.
 * A stroke without segments (or of zero length) produces a single stamp.
 */
export function computeStamps(
  stroke: Pick<SanitizedStroke, "start" | "segments" | "width" | "widthEnd"> & { aspect?: number },
): Stamp[] {
  return sampleStamps(stroke).stamps.map(({ x, y, width }) => ({ x, y, width }));
}

/** Like `computeStamps`, but also returns each stamp's distance along the path and the path length. */
export function sampleStamps(
  stroke: Pick<SanitizedStroke, "start" | "segments" | "width" | "widthEnd"> & { aspect?: number },
): { stamps: PathStamp[]; length: number } {
  const aspect = stroke.aspect ?? 1;
  const pts = flattenPath(stroke.start, stroke.segments);
  const total = pts[pts.length - 1].d;
  const widthAt = (d: number) =>
    total > 0 ? stroke.width + (stroke.widthEnd - stroke.width) * (d / total) : stroke.width;

  if (total < 1e-6) return { stamps: [{ x: pts[0].x, y: pts[0].y, width: stroke.width, d: 0 }], length: 0 };

  const stamps: PathStamp[] = [];
  let i = 0; // index of the polyline segment containing distance d
  const at = (d: number): PathStamp => {
    while (i < pts.length - 2 && pts[i + 1].d < d) i++;
    const a = pts[i];
    const b = pts[i + 1];
    const span = b.d - a.d;
    const f = span > 0 ? (d - a.d) / span : 0;
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, width: widthAt(d), d };
  };

  let d = 0;
  let lastD = 0;
  while (d <= total) {
    stamps.push(at(d));
    lastD = d;
    d += stampSpacing(widthAt(d), aspect);
  }
  // Make sure the stroke reaches its end point.
  if (total - lastD > 0.25) stamps.push(at(total));
  return { stamps, length: total };
}
