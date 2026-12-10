/**
 * Compact stroke format: the same stroke with short keys and the path as one
 * list of points, so a model writes fewer output tokens per stroke.
 *
 *   full:    {"color":"#e76f51","width":6,"widthEnd":2,"hardness":0.5,"start":[100,500],
 *             "segments":[{"c1":[200,400],"c2":[300,600],"end":[400,500]},{"end":[700,500]}]}
 *   compact: {"c":"#e76f51","w":[6,2],"h":0.5,"p":[[100,500],[200,400,300,600,400,500],[700,500]]}
 *
 * Keys: c color, c2 color2, w width (a number, or [width, widthEnd] for a
 * taper), o opacity, h hardness, s shape, a aspect, r angle (rotation),
 * p path. The rarer fields (medium, load, texture, wet, erase, seed, paper)
 * keep their names.
 *
 * Path: the first item is the start point [x, y]. Each further item is a
 * straight line to [x, y] or a cubic Bézier [c1x, c1y, c2x, c2y, x, y].
 * A path of one point is a single stamp.
 *
 * `expandCompactStroke` turns a compact stroke into the full format, which
 * then goes through `sanitizeStroke` as usual. Long keys pass through
 * unchanged, so a stroke that mixes both formats still works.
 */

import type { Point, Segment, Stroke } from "./schema.js";

/** Short key → full key (path and w are handled separately). */
const SHORT_KEYS: Record<string, string> = {
  c: "color",
  c2: "color2",
  o: "opacity",
  h: "hardness",
  s: "shape",
  a: "aspect",
  r: "angle",
};
const LONG_KEYS: Record<string, string> = Object.fromEntries(Object.entries(SHORT_KEYS).map(([s, l]) => [l, s]));

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isNumList = (v: unknown): v is number[] => Array.isArray(v) && v.every(isNum);

/**
 * Expand one compact stroke to the full stroke format. Anything that is not a
 * plain object is returned unchanged (sanitizing rejects it). Path items with
 * the wrong number of values are skipped with a warning.
 */
export function expandCompactStroke(input: unknown, warn?: (message: string) => void): unknown {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return input;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === "p") continue;
    if (key === "w") {
      if (Array.isArray(value)) {
        out.width = value[0];
        if (value.length > 1) out.widthEnd = value[1];
      } else out.width = value;
      continue;
    }
    // A long key wins over its short form if both are given.
    const long = SHORT_KEYS[key];
    if (long) {
      if (!(long in input)) out[long] = value;
    } else out[key] = value;
  }

  const path = (input as { p?: unknown }).p;
  if (path !== undefined) {
    if (!Array.isArray(path) || path.length === 0 || !isNumList(path[0]) || path[0].length !== 2) {
      warn?.("p must start with the start point [x, y]");
      return out; // no start: sanitizing drops the stroke
    }
    out.start = path[0] as Point;
    const segments: Segment[] = [];
    path.slice(1).forEach((item, i) => {
      if (isNumList(item) && item.length === 2) segments.push({ end: [item[0], item[1]] });
      else if (isNumList(item) && item.length === 6) {
        segments.push({ c1: [item[0], item[1]], c2: [item[2], item[3]], end: [item[4], item[5]] });
      } else warn?.(`p item ${i + 2} skipped: needs [x, y] or [c1x, c1y, c2x, c2y, x, y]`);
    });
    if (segments.length > 0) out.segments = segments;
  }
  return out;
}

/** The compact form of a full stroke (for converting stroke files and measuring). */
export function compactStroke(stroke: Stroke): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(stroke)) {
    if (value === undefined || key === "start" || key === "segments" || key === "widthEnd") continue;
    if (key === "width") out.w = stroke.widthEnd !== undefined ? [value, stroke.widthEnd] : value;
    else out[LONG_KEYS[key] ?? key] = value;
  }
  out.p = [
    stroke.start,
    ...(stroke.segments ?? []).map((g) => (g.c1 || g.c2 ? [...(g.c1 ?? g.c2)!, ...(g.c2 ?? g.c1)!, ...g.end] : g.end)),
  ];
  return out;
}
