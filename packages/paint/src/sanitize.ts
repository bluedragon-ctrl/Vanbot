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
  /** Notes on dropped, ignored or clamped input, each prefixed with the stroke's 1-based number. */
  warnings: string[];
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

/** Receives one short, model-readable note per problem found while sanitizing a stroke. */
export type SanitizeWarn = (message: string) => void;

const STROKE_KEYS: ReadonlySet<string> = new Set(Object.keys(StrokeSchema.shape));
const SEGMENT_KEYS: ReadonlySet<string> = new Set(["c1", "c2", "end"]);

const fmt = (v: number) => String(Math.round(v * 100) / 100);

/** Notes for fields the stroke schema does not know (they are ignored). */
function unknownFieldNotes(input: unknown, warn: SanitizeWarn) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const rec = input as Record<string, unknown>;
  const extra = Object.keys(rec).filter((k) => !STROKE_KEYS.has(k));
  if (extra.length) warn(`unknown field${extra.length > 1 ? "s" : ""} ${extra.map((k) => `"${k}"`).join(", ")} ignored`);
  if (Array.isArray(rec.segments)) {
    const segExtra = new Set<string>();
    for (const seg of rec.segments) {
      if (seg && typeof seg === "object") for (const k of Object.keys(seg)) if (!SEGMENT_KEYS.has(k)) segExtra.add(k);
    }
    if (segExtra.size) warn(`unknown segment field${segExtra.size > 1 ? "s" : ""} ${[...segExtra].map((k) => `"${k}"`).join(", ")} ignored`);
  }
}

/** Why the stroke failed validation, in one line. */
function invalidNote(error: { issues: { path: PropertyKey[]; message: string }[] }): string {
  const first = error.issues[0];
  if (!first) return "invalid stroke, dropped";
  const where = first.path.length ? first.path.map(String).join(".") : "stroke";
  return `invalid ${where}: ${first.message}; stroke dropped`;
}

/**
 * Validate and sanitize one stroke. Returns null if it is unusable.
 * `warn`, if given, is told about everything that was dropped, ignored or
 * clamped, so the painter can learn from it.
 */
export function sanitizeStroke(input: unknown, opts: SanitizeOptions, warn?: SanitizeWarn): SanitizedStroke | null {
  const parsed = StrokeSchema.safeParse(input);
  if (!parsed.success) {
    warn?.(invalidNote(parsed.error));
    return null;
  }
  const s = parsed.data;
  const note: SanitizeWarn = warn ?? (() => {});
  if (warn) unknownFieldNotes(input, warn);
  const clampNote = (name: string, v: number | undefined, lo: number, hi: number) => {
    if (v !== undefined && (v < lo || v > hi)) note(`${name} ${fmt(v)} clamped to ${fmt(clamp(v, lo, hi))}`);
  };

  const { canvasWidth: W, canvasHeight: H } = opts;
  const margin = opts.margin ?? Math.max(W, H) * 0.05;
  const maxWidth = Math.max(W, H);
  let pointsClamped = 0;
  const pt = (p: Point): Point => {
    const q: Point = [clamp(p[0], -margin, W + margin), clamp(p[1], -margin, H + margin)];
    if (q[0] !== p[0] || q[1] !== p[1]) pointsClamped++;
    return q;
  };

  const shape = s.shape ?? "round";
  if (shape === "round" || shape === "square") {
    const ignored = [s.aspect !== undefined && "aspect", shape === "round" && s.angle !== undefined && s.angle % 360 !== 0 && "angle"].filter(Boolean);
    if (ignored.length) note(`${ignored.join(" and ")} ignored: only flat and ellipse tips use ${ignored.length > 1 ? "them" : "it"}`);
  }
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
  clampNote("width", s.width, 1, maxWidth);
  clampNote("widthEnd", s.widthEnd, 1, maxWidth);
  clampNote("opacity", s.opacity, 0, 1);
  clampNote("hardness", s.hardness, 0, 1);

  // Render cost grows with path length: keep at most MAX_SEGMENTS segments
  // and stop once the path gets longer than maxPathLength.
  const maxLen = opts.maxPathLength ?? 4 * Math.max(W, H);
  const start = pt(s.start);
  const segments: SanitizedSegment[] = [];
  let prev = start;
  let len = 0;
  const given = s.segments ?? [];
  if (given.length > MAX_SEGMENTS) note(`${given.length} segments: only the first ${MAX_SEGMENTS} kept`);
  for (const seg of given.slice(0, MAX_SEGMENTS)) {
    // If only one control point is given, use it for both.
    const c1 = seg.c1 ?? seg.c2;
    const c2 = seg.c2 ?? seg.c1;
    const out: SanitizedSegment = { end: pt(seg.end) };
    if (c1 && c2) {
      out.c1 = pt(c1);
      out.c2 = pt(c2);
    }
    len += out.c1 && out.c2 ? dist(prev, out.c1) + dist(out.c1, out.c2) + dist(out.c2, out.end) : dist(prev, out.end);
    if (len > maxLen && segments.length > 0) {
      note(`path longer than ${Math.round(maxLen)} px: cut after segment ${segments.length}`);
      break;
    }
    segments.push(out);
    prev = out.end;
  }
  if (pointsClamped) {
    note(`${pointsClamped} point${pointsClamped > 1 ? "s" : ""} more than ${Math.round(margin)} px outside the canvas moved to that limit`);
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
  if (!s.color) {
    note("no color (required unless erase is true); stroke dropped");
    return null;
  }

  const givenMedium = s.medium?.trim().toLowerCase();
  const medium: Medium = isMedium(givenMedium) ? givenMedium : (opts.defaults?.medium ?? DEFAULT_MEDIUM);
  if (s.medium !== undefined && !isMedium(givenMedium)) note(`unknown medium "${s.medium}": painted in ${medium}`);
  clampNote("load", s.load, 0, 1);
  clampNote("texture", s.texture, 0, 1);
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
  else if (s.wet === true) note(`wet ignored: only watercolor and ink paint wet-in-wet, this stroke is ${medium}`);
  // The paper only shows through textured paint; "smooth" is the default.
  const paperIn = s.paper?.trim().toLowerCase();
  const paper = isPaper(paperIn) ? paperIn : opts.defaults?.paper;
  if (s.paper !== undefined && !isPaper(paperIn)) note(`unknown paper "${s.paper}": painted on ${paper ?? "smooth"}`);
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
  const warnings: string[] = [];
  list.forEach((item, i) => {
    const s = sanitizeStroke(item, opts, (m) => warnings.push(`stroke ${i + 1}: ${m}`));
    if (s) strokes.push(s);
    else dropped++;
  });
  const max = Math.max(0, Math.floor(opts.maxStrokes ?? Infinity));
  const truncated = Math.max(0, strokes.length - max);
  if (truncated > 0) strokes.length = max;
  return { strokes, dropped, truncated, warnings };
}
