import {
  DEFAULT_ASPECT,
  MAX_SEGMENTS,
  StrokeSchema,
  type Point,
  type SanitizedSegment,
  type SanitizedStroke,
} from "./schema.js";
import { DEFAULT_MEDIUM, isMedium, MEDIUM_PARAMS, type Medium } from "./media.js";
import { isPaper, type Paper } from "./paper.js";

export interface SanitizeOptions {
  canvasWidth: number;
  canvasHeight: number;
  /** Strokes beyond this count are dropped. Default: unlimited. */
  maxStrokes?: number;
  /** How far outside the canvas points may lie. Default: 5% of the larger side. */
  margin?: number;
  /**
   * Longest path a stroke may have, px (measured along its control polygon,
   * which is never shorter than the curve). Segments past it are dropped.
   * Default: 4 × the larger canvas side.
   */
  maxPathLength?: number;
  /**
   * Defaults for effect fields the stroke does not set (e.g. a call-level
   * medium or the style persona's). Unset: the medium's preset defaults,
   * and medium "digital".
   */
  defaults?: { medium?: Medium; texture?: number; load?: number; paper?: Paper };
  /**
   * Canvas background colour, used by eraser strokes. Unset: an eraser stroke
   * keeps its own colour (already-sanitized strokes carry the background), else white.
   */
  background?: string;
}

export interface SanitizeResult {
  strokes: SanitizedStroke[];
  /** Strokes that failed validation and were dropped. */
  dropped: number;
  /** Valid strokes cut off by `maxStrokes`. */
  truncated: number;
}

export const MIN_ASPECT = 0.02;

/** Media that can be painted wet-in-wet (`wet`). */
export const WET_MEDIA: ReadonlySet<Medium> = new Set<Medium>(["watercolor", "ink"]);

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

const dist = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]);

function normalizeColor(c: string): string {
  let hex = c.slice(1).toLowerCase();
  if (hex.length === 3) hex = hex.replace(/./g, (ch) => ch + ch);
  return "#" + hex;
}

/** Validate and sanitize one stroke. Returns null if it is unusable. */
export function sanitizeStroke(input: unknown, opts: SanitizeOptions): SanitizedStroke | null {
  const parsed = StrokeSchema.safeParse(input);
  if (!parsed.success) return null;
  const s = parsed.data;

  const { canvasWidth: W, canvasHeight: H } = opts;
  const margin = opts.margin ?? Math.max(W, H) * 0.05;
  const maxWidth = Math.max(W, H);
  const pt = (p: Point): Point => [clamp(p[0], -margin, W + margin), clamp(p[1], -margin, H + margin)];

  const shape = s.shape ?? "round";
  let aspect = s.aspect ?? DEFAULT_ASPECT[shape];
  let angle = s.angle ?? 0;
  if (shape === "round" || shape === "square") {
    aspect = 1;
  } else {
    if (aspect <= 0) aspect = MIN_ASPECT;
    // A tip taller than wide is the same tip rotated by 90 degrees.
    if (aspect > 1) {
      aspect = 1 / aspect;
      angle += 90;
    }
    aspect = clamp(aspect, MIN_ASPECT, 1);
  }
  angle = ((angle % 360) + 360) % 360;

  const width = clamp(s.width, 1, maxWidth);
  const widthEnd = clamp(s.widthEnd ?? s.width, 1, maxWidth);

  // Render cost grows with path length: keep at most MAX_SEGMENTS segments
  // and stop once the path gets longer than maxPathLength.
  const maxLen = opts.maxPathLength ?? 4 * Math.max(W, H);
  const start = pt(s.start);
  const segments: SanitizedSegment[] = [];
  let prev = start;
  let len = 0;
  for (const seg of (s.segments ?? []).slice(0, MAX_SEGMENTS)) {
    // If only one control point is given, use it for both.
    const c1 = seg.c1 ?? seg.c2;
    const c2 = seg.c2 ?? seg.c1;
    const out: SanitizedSegment = { end: pt(seg.end) };
    if (c1 && c2) {
      out.c1 = pt(c1);
      out.c2 = pt(c2);
    }
    len += out.c1 && out.c2 ? dist(prev, out.c1) + dist(out.c1, out.c2) + dist(out.c2, out.end) : dist(prev, out.end);
    if (len > maxLen && segments.length > 0) break;
    segments.push(out);
    prev = out.end;
  }

  if (s.erase === true) {
    // The background is a flat colour, so erasing is flat paint in that colour:
    // no medium effects, grain or paper that would leave a visible patch.
    const bg = opts.background ?? s.color ?? "#ffffff";
    if (!/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(bg)) return null;
    return {
      shape,
      color: normalizeColor(bg),
      opacity: clamp(s.opacity ?? 1, 0, 1),
      width,
      widthEnd,
      aspect,
      angle,
      hardness: clamp(s.hardness ?? 1, 0, 1),
      start,
      segments,
      medium: "digital",
      load: 1,
      texture: 0,
      erase: true,
    };
  }
  if (!s.color) return null;

  const given = s.medium?.trim().toLowerCase();
  const medium: Medium = isMedium(given) ? given : (opts.defaults?.medium ?? DEFAULT_MEDIUM);
  const preset = MEDIUM_PARAMS[medium];
  const out: SanitizedStroke = {
    shape,
    color: normalizeColor(s.color),
    opacity: clamp(s.opacity ?? 1, 0, 1),
    width,
    widthEnd,
    aspect,
    angle,
    hardness: clamp(s.hardness ?? 1, 0, 1),
    start,
    segments,
    medium,
    load: clamp(s.load ?? opts.defaults?.load ?? preset.load, 0, 1),
    texture: clamp(s.texture ?? opts.defaults?.texture ?? preset.texture, 0, 1),
  };
  if (s.color2) out.color2 = normalizeColor(s.color2);
  if (s.wet === true && WET_MEDIA.has(medium)) out.wet = true;
  // The paper only shows through textured paint; "smooth" is the default.
  const paperIn = s.paper?.trim().toLowerCase();
  const paper = isPaper(paperIn) ? paperIn : opts.defaults?.paper;
  if (medium !== "digital" && paper && paper !== "smooth") out.paper = paper;
  if (s.seed !== undefined) out.seed = Math.round(clamp(s.seed, -2147483648, 2147483647));
  return out;
}

/**
 * Sanitize a list of strokes: fill in defaults, clamp values, drop invalid
 * strokes (instead of failing the whole list) and truncate to `maxStrokes`.
 */
export function sanitizeStrokes(input: unknown, opts: SanitizeOptions): SanitizeResult {
  const list = Array.isArray(input) ? input : [];
  const strokes: SanitizedStroke[] = [];
  let dropped = Array.isArray(input) ? 0 : input == null ? 0 : 1;
  for (const item of list) {
    const s = sanitizeStroke(item, opts);
    if (s) strokes.push(s);
    else dropped++;
  }
  const max = Math.max(0, Math.floor(opts.maxStrokes ?? Infinity));
  const truncated = Math.max(0, strokes.length - max);
  if (truncated > 0) strokes.length = max;
  return { strokes, dropped, truncated };
}
