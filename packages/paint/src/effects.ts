import type { CanvasFactory, CanvasLike, Context2DLike, ImageDataLike } from "./canvas-types.js";
import { MEDIUM_PARAMS, type MediumParams } from "./media.js";
import { fbm1D, hashString, mulberry32, noiseTile, valueNoise1D } from "./noise.js";
import { renderCoverage } from "./mask.js";
import { fineToothTile, PAPER_PARAMS, paperTile } from "./paper.js";
import { sampleStamps, stampSpacing } from "./sampling.js";
import type { SanitizedStroke } from "./schema.js";

/**
 * Paint effects for every medium except "digital" (see media.ts).
 *
 * Same idea as the flat engine (a max-coverage mask of the tip, coloured
 * per pixel), plus:
 * - Stamps get a pressure ramp (width at touch-down / lift-off), a paint
 *   blob, and a slow sideways / width wobble.
 * - Every stamp has a dryness (light touch at the ends + paint load running
 *   out), quantized to DRY_LEVELS.
 * - A second "bristle" layer: at every stamp a strip with a seeded 1D bristle
 *   profile across the brush is drawn rotated to the path direction (scaled to
 *   the stamp width, so bristles converge on tapers). Channels: R = paint
 *   density (gaps between bristles, wider when dry), G = where colour 2 is
 *   loaded, B = per-bristle lightness. Strips are drawn source-over in path
 *   order, so each pixel keeps the most recent stamp's values.
 * - Per pixel: alpha = coverage × bristle density, with noise on the soft
 *   edge, paper grain and wash blotches; colour gets low-frequency and
 *   per-bristle lightness variation and the colour-2 mix.
 * - Ragged ends: where the brush touches down and lifts off inside the
 *   canvas, every row across the path stops a seeded distance short of the
 *   tip outline and fades out, so ends fray like real bristles instead of
 *   showing the tip's clean geometric shape. The lift-off frays more (and
 *   more with a dry brush); it appears once the stroke is complete.
 * - Paper (stroke.paper): a canvas-fixed tooth texture replaces the fine
 *   grain; a dry brush skips its valleys.
 * - Watercolor: the outline wanders (the mask is sampled through a
 *   canvas-fixed displacement field), pigment collects at the edge (mask −
 *   blurred mask) and settles in the paper valleys (granulation), both as
 *   extra pigment density; the layer is composited as a multiply glaze.
 * - Wet-in-wet (stroke.wet): where earlier strokes of the same step left the
 *   paper wet (deps.wet), the mask is mixed with a widely blurred, warped copy
 *   of itself, so the paint bleeds softly into the wet area and stops at its
 *   edge. Finished watercolor and wet strokes write their coverage to the map.
 * - Dry drawing media (charcoal, pencil): pigment sticks to the peaks of the
 *   paper; the lighter the mark at a pixel, the more valleys stay white.
 * - Impasto (oil, dry): a height field (coverage × bristle density + lumps)
 *   shades every pixel by its slope towards a light in the upper left.
 *
 * All randomness comes from seeded noise: the stroke's seed (hash of its own
 * data) for its pattern, and tiles fixed to canvas coordinates for grain, so
 * rendering a prefix of the stamps (`progress`) gives a prefix of the stroke.
 */

/** Dryness levels (column groups of the bristle texture). */
export const DRY_LEVELS = 32;
/**
 * Texture columns per level. Alpha ramps up over the first and down over the
 * last columns, so consecutive strips (which overlap) blend instead of
 * stepping from one dryness level to the next.
 */
const LEVEL_ALPHA = [0, 0.45, 1, 1, 1, 1, 0.45, 0];
const LEVEL_COLS = LEVEL_ALPHA.length;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (t: number) => {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
};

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

/** Texture strength multiplier: 1 at texture 0.5. */
export const textureScale = (texture: number) => 2 * clamp01(texture);

/**
 * Stamps of a stroke with all shape effects applied (pressure, blob, wobble,
 * paint amount). Every value depends only on the stamp's position along the
 * path, never on `progress`. The first stamp's bristle strip reaches back over
 * the start cap and the last one's ahead over the end cap; a sharp turn gets a
 * longer strip so the outside of the corner is covered.
 */
/** Visible area of the canvas; ends of a stroke outside it get no touch-down or lift-off. */
export interface CanvasBounds {
  width: number;
  height: number;
}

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
  const outside = (p: { x: number; y: number } | undefined) =>
    !!bounds && !!p && (p.x < 0 || p.y < 0 || p.x > bounds.width || p.y > bounds.height);
  const startOut = outside(stamps[0]);
  const endOut = outside(stamps[stamps.length - 1]);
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

/** Ragged end of a stroke, in the frame of its first or last stamp. */
interface RaggedEnd {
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

function raggedEnd(stroke: SanitizedStroke, st: EffectStamp, outward: 1 | -1, P: MediumParams, seed: number): RaggedEnd | null {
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
function raggedKeep(r: RaggedEnd, gx: number, gy: number): number {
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

/**
 * Bristle texture of a stroke: DRY_LEVELS groups of LEVEL_COLS columns,
 * each a 1D profile across the brush (rows), drawn stretched along the path.
 */
export function renderBristleTexture(factory: CanvasFactory, stroke: SanitizedStroke, P: MediumParams, seed: number): CanvasLike {
  // DRY_LEVELS groups of LEVEL_COLS columns, one per dryness level.
  const ts = textureScale(stroke.texture);
  const w0 = Math.max(stroke.width, stroke.widthEnd);
  const N = Math.min(512, Math.max(16, Math.ceil(1.7 * w0)));
  const count = Math.max(4, Math.round(Math.max(1, P.bristles) * Math.sqrt(Math.max(1, w0) / 30)));
  const rng = mulberry32(seed ^ 0x9e3779b9);

  // Bristle density p(u), u across the strip in [-0.85, 0.85] brush widths.
  const p = new Float32Array(N);
  const span = 1.7;
  for (let k = 0; k < count * 1.3; k++) {
    const c = (rng() * 2 - 1) * 0.62;
    const hw = ((0.45 + 0.75 * rng()) * 1.6) / count; // neighbours overlap; gaps are occasional
    const v = 0.5 + 0.5 * rng();
    for (let j = 0; j < N; j++) {
      const uu = ((j + 0.5) / N - 0.5) * span;
      const q = (uu - c) / hw;
      if (q > -1 && q < 1) {
        const b = 1 - q * q;
        p[j] += v * b * b;
      }
    }
  }
  // Normalize so the densest bristles reach 1 (gaps open from the sparse ones).
  let pmax = 0;
  for (let j = 0; j < N; j++) pmax = Math.max(pmax, p[j]);
  for (let j = 0; j < N; j++) p[j] = clamp01(p[j] / (0.8 * (pmax || 1)));
  // A single dab (no path) is pressed, not dragged: much weaker streaks.
  const dab = stroke.segments.length === 0 ? 0.2 : 1;
  const contrast = Math.min(0.95, P.bristleContrast * ts * dab);
  const canvas = factory(DRY_LEVELS * LEVEL_COLS, N);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas factory returned a canvas without a 2d context");
  const img = ctx.createImageData(DRY_LEVELS * LEVEL_COLS, N);
  const d = img.data;
  const rowW = DRY_LEVELS * LEVEL_COLS;
  for (let j = 0; j < N; j++) {
    const uu = ((j + 0.5) / N - 0.5) * span;
    // Fewer bristles towards the sides of the brush.
    const side = 1 - 0.35 * smoothstep((Math.abs(uu) - 0.3) / 0.25);
    const pj = clamp01(p[j]) * side;
    // Most bristles lay down full paint (an opaque stroke must still cover);
    // only the sparse ones leave thinner streaks.
    const base = 1 - contrast * (1 - smoothstep(pj / 0.55));
    const g = smoothstep((valueNoise1D(uu * count * 0.35, seed + 5) - 0.42) / 0.2);
    const b = 0.5 + (valueNoise1D(uu * count * 0.8, seed + 6) - 0.5) * dab;
    for (let lv = 0; lv < DRY_LEVELS; lv++) {
      const dry = lv / (DRY_LEVELS - 1);
      // Dry brush: only the densest bristles still leave paint.
      const theta = 1.2 * dry - 0.25;
      const gate = smoothstep((pj - theta) / 0.2);
      const r = base * gate * (1 - 0.3 * dry);
      for (let cc = 0; cc < LEVEL_COLS; cc++) {
        const i = (j * rowW + lv * LEVEL_COLS + cc) * 4;
        d[i] = Math.round(r * 255);
        d[i + 1] = Math.round(g * 255);
        d[i + 2] = Math.round(b * 255);
        d[i + 3] = Math.round(LEVEL_ALPHA[cc] * 255);
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** Shading per unit of paint-surface slope (impasto). */
const IMPASTO_GAIN = 3;

/** Pigment density range and resolution of the density table. */
const RHO_MIN = 0.3;
const RHO_MAX = 4.3;
const RHO_STEPS = 64;
let rhoT: Float32Array | null = null;
/** 255·(v/255)^ρ for ρ = RHO_MIN + row / RHO_STEPS, v = 0..255 (row-major, 256 per row). */
function rhoTable(): Float32Array {
  if (rhoT) return rhoT;
  const rows = Math.round((RHO_MAX - RHO_MIN) * RHO_STEPS) + 1;
  rhoT = new Float32Array(rows * 256);
  for (let k = 0; k < rows; k++) {
    const rho = RHO_MIN + k / RHO_STEPS;
    for (let v = 0; v < 256; v++) rhoT[k * 256 + v] = 255 * Math.pow(v / 255, rho);
  }
  return rhoT;
}

/** Shared canvas-fixed noise tiles (fine grain, mid-size edge noise, large blotches). */
const tiles = () => ({
  fine: noiseTile(256, 2, 11, 2),
  mid: noiseTile(256, 10, 37, 2),
  low: noiseTile(512, 128, 23, 3),
});
/** Displacement field for the wandering watercolor edge (x and y), values 0..1. */
const spreadTiles = () => ({ sx: noiseTile(512, 40, 101, 3), sy: noiseTile(512, 40, 103, 3) });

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

export interface TexturedRenderDeps {
  factory: CanvasFactory;
  /** Coverage tip mask (grey on black) for the stroke at a reference size (the brush size / scale). */
  tip: { canvas: CanvasLike; size: number };
  /** Mask resolution divisor (maskScale); 1 = full resolution. */
  scale?: number;
  /** Cached bristle texture for the stroke. */
  bristles: (stroke: SanitizedStroke, P: MediumParams, seed: number) => CanvasLike;
  /** Cached effect stamps for the stroke. */
  stamps: (stroke: SanitizedStroke, P: MediumParams, seed: number, bounds?: CanvasBounds) => EffectStamp[];
  /** Wetness of the current step; omitted = no wet-in-wet (everything dry). */
  wet?: WetMap;
  /**
   * Animation cache of a stroke (for this canvas size and wet map version),
   * created if `create`; omitted = every frame is painted from scratch.
   */
  reveal?: (stroke: SanitizedStroke, W: number, H: number, create: boolean) => RevealCache | undefined;
}

function parseHex(color: string): [number, number, number] {
  const n = parseInt(color.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Box-blurred copy of a mask (channel 0 of RGBA data, w×h), radius ~r px,
 * computed on a grid downsampled by `step` (clamp-to-edge). Sample it with
 * `sampleGrid`.
 */
function blurMask(data: Uint8ClampedArray, w: number, h: number, r: number): { g: Float32Array; gw: number; gh: number; step: number } {
  const step = Math.max(1, Math.floor(r / 3));
  const gw = Math.ceil(w / step);
  const gh = Math.ceil(h / step);
  const g = new Float32Array(gw * gh);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      let sum = 0;
      let cnt = 0;
      for (let yy = y * step; yy < Math.min(h, (y + 1) * step); yy++)
        for (let xx = x * step; xx < Math.min(w, (x + 1) * step); xx++) {
          sum += data[(yy * w + xx) * 4];
          cnt++;
        }
      g[y * gw + x] = sum / (255 * cnt);
    }
  }
  const rr = Math.max(1, Math.round(r / step / 2));
  const tmp = new Float32Array(gw * gh);
  // Two box passes in each direction ≈ a tent filter of radius ~r.
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        let sum = 0;
        for (let k = -rr; k <= rr; k++) sum += g[y * gw + Math.min(gw - 1, Math.max(0, x + k))];
        tmp[y * gw + x] = sum / (2 * rr + 1);
      }
    }
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        let sum = 0;
        for (let k = -rr; k <= rr; k++) sum += tmp[Math.min(gh - 1, Math.max(0, y + k)) * gw + x];
        g[y * gw + x] = sum / (2 * rr + 1);
      }
    }
  }
  return { g, gw, gh, step };
}

/** Bilinear sample of a blurred grid at layer pixel (x, y) (pixel centres at +0.5). */
function sampleGrid(b: { g: Float32Array; gw: number; gh: number; step: number }, x: number, y: number): number {
  const fx = Math.min(b.gw - 1, Math.max(0, x / b.step - 0.5));
  const fy = Math.min(b.gh - 1, Math.max(0, y / b.step - 0.5));
  const ix = Math.min(b.gw - 2, Math.floor(fx));
  const iy = Math.min(b.gh - 2, Math.floor(fy));
  if (ix < 0 || iy < 0) return b.g[Math.max(0, iy) * b.gw + Math.max(0, ix)];
  const tx = fx - ix;
  const ty = fy - iy;
  const i = iy * b.gw + ix;
  const top = b.g[i] + (b.g[i + 1] - b.g[i]) * tx;
  const bot = b.g[i + b.gw] + (b.g[i + b.gw + 1] - b.g[i + b.gw]) * tx;
  return top + (bot - top) * ty;
}

/** Bilinear sample of a mask (channel 0 of RGBA data, w×h) at (x, y), clamp-to-edge, 0..1. */
function sampleMask(d: Uint8ClampedArray, w: number, h: number, x: number, y: number): number {
  const fx = Math.min(w - 1, Math.max(0, x - 0.5));
  const fy = Math.min(h - 1, Math.max(0, y - 0.5));
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const ix1 = Math.min(w - 1, ix + 1);
  const iy1 = Math.min(h - 1, iy + 1);
  const tx = fx - ix;
  const ty = fy - iy;
  const a = d[(iy * w + ix) * 4];
  const b = d[(iy * w + ix1) * 4];
  const c = d[(iy1 * w + ix) * 4];
  const e = d[(iy1 * w + ix1) * 4];
  const top = a + (b - a) * tx;
  const bot = c + (e - c) * tx;
  return (top + (bot - top) * ty) / 255;
}

/**
 * Share of a multiply stroke painted as opaque body colour: only near-white,
 * unsaturated paint (Chinese white) covers what is under it.
 */
export function whiteCover(color: string): number {
  const [r, g, b] = parseHex(color);
  return 0.85 * smoothstep((Math.min(r, g, b) / 255 - 0.8) / 0.15);
}

/** Render a stroke with paint effects. See the module comment. */
export function renderTexturedStroke(ctx: Context2DLike, stroke: SanitizedStroke, progress: number, deps: TexturedRenderDeps): void {
  const P = MEDIUM_PARAMS[stroke.medium];
  const seed = strokeSeed(stroke);
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  const all = deps.stamps(stroke, P, seed, { width: W, height: H });
  const wet = deps.wet && deps.wet.width === W && deps.wet.height === H ? deps.wet : undefined;
  if (progress >= 1 || !deps.reveal) {
    const n = progress >= 1 ? all.length : Math.max(1, Math.ceil(all.length * progress));
    // The finished stroke may already be painted (cached by the animation's frames).
    const cached = progress >= 1 ? deps.reveal?.(stroke, W, H, false) : undefined;
    const L = cached?.full !== undefined ? cached.full : paintLayer(W, H, stroke, n, all, P, seed, deps);
    if (!L) return;
    compositeLayer(ctx, stroke, P, L.layer, L);
    if (L.wet && wet) commitWet(wet, L);
    return;
  }
  revealFrame(ctx, stroke, P, all, Math.max(1, Math.ceil(all.length * progress)), seed, deps);
}

/** A stroke painted on its own layer, ready to composite. */
interface PaintedLayer {
  layer: CanvasLike;
  bx: number;
  by: number;
  bw: number;
  bh: number;
  /** How far paint may reach beyond the stamps (spread, bleed), px. */
  pad: number;
  /** Wetness this stroke leaves on the paper (bw×bh), or null. */
  wet: Uint8Array | null;
}

/** Stamp rectangles (canvas px) of the first n stamps, for a tip mask of `tip.size` px brush width. */
function stampRects(all: EffectStamp[], n: number, tip: { canvas: CanvasLike; size: number }) {
  const rects: { x: number; y: number; w: number; h: number }[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const s = all[i];
    const k = s.width / tip.size;
    const w = tip.canvas.width * k;
    const h = tip.canvas.height * k;
    rects[i] = { x: s.x - w / 2, y: s.y - h / 2, w, h };
  }
  return rects;
}

function compositeLayer(ctx: Context2DLike, stroke: SanitizedStroke, P: MediumParams, layer: CanvasLike, b: { bx: number; by: number; bw: number; bh: number }) {
  const { bx, by, bw, bh } = b;
  ctx.save();
  if (P.blend === "multiply") {
    // A glaze, except for the share of near-white paint that covers.
    const cover = whiteCover(stroke.color);
    if (cover < 1) {
      ctx.globalAlpha = stroke.opacity * (1 - cover);
      ctx.globalCompositeOperation = "multiply";
      ctx.drawImage(layer, bx, by, bw, bh);
    }
    if (cover > 0) {
      ctx.globalAlpha = stroke.opacity * cover;
      ctx.globalCompositeOperation = "source-over";
      ctx.drawImage(layer, bx, by, bw, bh);
    }
  } else {
    ctx.globalAlpha = stroke.opacity;
    ctx.globalCompositeOperation = "source-over";
    ctx.drawImage(layer, bx, by, bw, bh);
  }
  ctx.restore();
}

function commitWet(map: WetMap, L: PaintedLayer) {
  const w = L.wet!;
  for (let py = 0; py < L.bh; py++) {
    const row = (L.by + py) * map.width + L.bx;
    for (let px = 0; px < L.bw; px++) {
      const v = w[py * L.bw + px];
      if (v > map.data[row + px]) map.data[row + px] = v;
    }
  }
  map.version = (map.version ?? 0) + 1;
}

/**
 * Animation frames (progress < 1): the finished stroke is painted once and
 * cached, and each frame reveals it through the coverage of the stamps so far
 * (drawn incrementally at reduced resolution, dilated by the layer's pad so
 * spread and bleed show too). Everything behind the moving front already looks
 * as it will when the stroke is done, and a frame costs little more than
 * compositing the layer, however big the brush.
 */
function revealFrame(
  ctx: Context2DLike,
  stroke: SanitizedStroke,
  P: MediumParams,
  all: EffectStamp[],
  n: number,
  seed: number,
  deps: TexturedRenderDeps,
) {
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  const rc = deps.reveal!(stroke, W, H, true)!;
  if (rc.full === undefined) rc.full = paintLayer(W, H, stroke, all.length, all, P, seed, deps);
  const L = rc.full;
  if (!L) return;
  const f = deps.factory;
  if (!rc.pre) {
    const rs = Math.max(1, deps.scale ?? 1);
    const sw = Math.ceil(L.bw / rs);
    const sh = Math.ceil(L.bh / rs);
    const rects = stampRects(all, all.length, deps.tip).map((r) => ({
      x: (r.x - L.pad - L.bx) / rs,
      y: (r.y - L.pad - L.by) / rs,
      w: (r.w + 2 * L.pad) / rs,
      h: (r.h + 2 * L.pad) / rs,
    }));
    const mk = () => {
      const c = f(sw, sh);
      const x = c.getContext("2d");
      if (!x) throw new Error("canvas factory returned a canvas without a 2d context");
      x.fillStyle = "#000000";
      x.fillRect(0, 0, sw, sh);
      x.imageSmoothingEnabled = true;
      x.globalCompositeOperation = "lighten";
      return { c, x };
    };
    const full = mk();
    for (const r of rects) full.x.drawImage(deps.tip.canvas, r.x, r.y, r.w, r.h);
    const fullMask = full.x.getImageData(0, 0, sw, sh).data;
    const pre = mk();
    const ratio = f(sw, sh);
    const ratioCtx = ratio.getContext("2d")!;
    const frame = f(L.bw, L.bh);
    const frameCtx = frame.getContext("2d")!;
    frameCtx.imageSmoothingEnabled = true;
    rc.pre = { rs, sw, sh, rects, fullMask, pre: pre.c, preCtx: pre.x, drawn: 0, ratio, ratioCtx, ratioImg: ratioCtx.createImageData(sw, sh), frame, frameCtx };
  }
  const R = rc.pre;
  if (n < R.drawn) {
    R.preCtx.globalCompositeOperation = "source-over";
    R.preCtx.fillRect(0, 0, R.sw, R.sh);
    R.preCtx.globalCompositeOperation = "lighten";
    R.drawn = 0;
  }
  for (let i = R.drawn; i < n; i++) {
    const r = R.rects[i];
    R.preCtx.drawImage(deps.tip.canvas, r.x, r.y, r.w, r.h);
  }
  R.drawn = n;
  // Reveal = prefix coverage / full coverage (1 wherever the stroke has no paint, so its edges stay sharp).
  const pd = R.preCtx.getImageData(0, 0, R.sw, R.sh).data;
  const rd = R.ratioImg.data;
  const fm = R.fullMask;
  for (let i = 0; i < pd.length; i += 4) {
    const fv = fm[i];
    rd[i + 3] = fv === 0 ? 255 : Math.min(255, Math.round((255 * pd[i]) / fv));
  }
  R.ratioCtx.putImageData(R.ratioImg, 0, 0);
  const fc = R.frameCtx;
  fc.globalCompositeOperation = "copy";
  fc.drawImage(L.layer, 0, 0, L.bw, L.bh);
  fc.globalCompositeOperation = "destination-in";
  fc.drawImage(R.ratio, 0, 0, R.sw * R.rs, R.sh * R.rs);
  fc.globalCompositeOperation = "source-over";
  compositeLayer(ctx, stroke, P, R.frame, L);
}

/** Per-stroke animation cache (see revealFrame); owned by the renderer. */
export interface RevealCache {
  full?: PaintedLayer | null;
  pre?: {
    rs: number;
    sw: number;
    sh: number;
    rects: { x: number; y: number; w: number; h: number }[];
    fullMask: Uint8ClampedArray;
    pre: CanvasLike;
    preCtx: Context2DLike;
    drawn: number;
    ratio: CanvasLike;
    ratioCtx: Context2DLike;
    ratioImg: ImageDataLike;
    frame: CanvasLike;
    frameCtx: Context2DLike;
  };
}

/** Paint the first n stamps of a stroke onto a layer of its own (all effects, not composited). */
function paintLayer(
  W: number,
  H: number,
  stroke: SanitizedStroke,
  n: number,
  all: EffectStamp[],
  P: MediumParams,
  seed: number,
  deps: TexturedRenderDeps,
): PaintedLayer | null {
  const tip = deps.tip;
  const ts = textureScale(stroke.texture);
  const w0 = Math.max(stroke.width, stroke.widthEnd);
  // Wandering edge: up to this many px in or out (the layer grows by it).
  const spreadA = P.spread > 0 ? Math.min(18, P.spread * ts * w0) : 0;
  // Wet-in-wet: the paint bleeds up to ~this far into wet paint around it.
  const wetMap = deps.wet && deps.wet.width === W && deps.wet.height === H ? deps.wet : null;
  const wetIn = stroke.wet && wetMap ? wetMap : null;
  const bleed = wetIn ? Math.min(40, Math.max(8, 5 + 0.35 * w0)) : 0;
  const reach = spreadA + bleed;
  const pad = reach > 0.5 ? Math.ceil(reach) + 1 : 0;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const rects = stampRects(all, n, tip);
  for (const r of rects) {
    if (r.x < x0) x0 = r.x;
    if (r.y < y0) y0 = r.y;
    if (r.x + r.w > x1) x1 = r.x + r.w;
    if (r.y + r.h > y1) y1 = r.y + r.h;
  }
  const bx = Math.max(0, Math.floor(x0) - pad);
  const by = Math.max(0, Math.floor(y0) - pad);
  const bw = Math.min(W, Math.ceil(x1) + pad) - bx;
  const bh = Math.min(H, Math.ceil(y1) + pad) - by;
  if (bw <= 0 || bh <= 0) return null;

  // 1. Coverage mask (max of all stamps), reduced resolution for big brushes.
  const scale = deps.scale ?? 1;
  for (const r of rects) {
    r.x -= bx;
    r.y -= by;
  }
  const { layer, ctx: lctx, img: cov } = renderCoverage(deps.factory, tip.canvas, rects, bw, bh, scale, stroke);
  const cd0 = cov.data;

  // 2. Bristle layer: strips rotated to the path, latest stamp on top.
  const tex = deps.bristles(stroke, P, seed);
  // Big brushes: drawn at reduced resolution too, but never coarser than
  // ~2.5 px per bristle (bristles are about sqrt(30 w) / P.bristles px wide).
  const bristleW = Math.sqrt(30 * w0) / Math.max(1, P.bristles);
  const bs = Math.max(1, Math.min(scale, Math.floor(bristleW / 2.5)));
  const bsw = Math.ceil(bw / bs);
  const bsh = Math.ceil(bh / bs);
  const blayer = deps.factory(bsw, bsh);
  const bctx = blayer.getContext("2d");
  if (!bctx) throw new Error("canvas factory returned a canvas without a 2d context");
  bctx.imageSmoothingEnabled = true;
  const texH = tex.height;
  for (let i = 0; i < n; i++) {
    const s = all[i];
    const across = s.across;
    const c = Math.cos(s.dir) / bs;
    const sn = Math.sin(s.dir) / bs;
    bctx.setTransform(c, sn, -sn, c, (s.x - bx) / bs, (s.y - by) / bs);
    const col = s.level * LEVEL_COLS;
    // Caps (first / last stamp, sharp turns): an opaque extension, then the feathered strip.
    if (s.back > s.half) bctx.drawImage(tex, col + 2, 0, LEVEL_COLS - 4, texH, -s.back, -across / 2, s.back, across);
    if (s.ahead > s.half) bctx.drawImage(tex, col + 2, 0, LEVEL_COLS - 4, texH, 0, -across / 2, s.ahead, across);
    bctx.drawImage(tex, col, 0, LEVEL_COLS, texH, -s.half, -across / 2, 2 * s.half, across);
  }
  bctx.setTransform(1, 0, 0, 1, 0, 0);
  let bri: Uint8ClampedArray;
  if (bs > 1) {
    const full = deps.factory(bw, bh);
    const fctx = full.getContext("2d");
    if (!fctx) throw new Error("canvas factory returned a canvas without a 2d context");
    fctx.imageSmoothingEnabled = true;
    fctx.drawImage(blayer, 0, 0, bsw * bs, bsh * bs);
    bri = fctx.getImageData(0, 0, bw, bh).data;
  } else bri = bctx.getImageData(0, 0, bw, bh).data;

  // 3. Per pixel: colour and alpha.
  const edge = Math.min(1, P.edgeNoise * ts);
  const grain = Math.min(0.95, P.grain * ts);
  const wash = Math.min(0.9, P.wash * ts);
  const colorVar = P.colorVar * ts;
  const bristleVar = P.bristleColorVar * ts;
  const { fine, mid, low } = tiles();
  const ox = seed & 1023;
  const oy = (seed >>> 10) & 1023;
  const [r1, g1, b1] = parseHex(stroke.color);
  const [r2, g2, b2] = stroke.color2 ? parseHex(stroke.color2) : [r1, g1, b1];
  const mix2 = stroke.color2 ? 0.85 : 0;
  const NEUTRAL = 0.85;
  const paperP = PAPER_PARAMS[stroke.paper ?? "smooth"];
  const paper = paperTile(stroke.paper ?? "smooth");
  const pgrain = Math.min(0.95, grain * (P.blend === "multiply" ? 1 : paperP.grain));
  const wet = P.blend === "multiply";
  const wetEdge = P.wetEdge;
  const tooth = paper && !wet ? paperP.tooth * Math.min(1, ts) : 0;
  // Pigment granulates in deep washes; pale tints stay smooth.
  const [lr, lg, lb] = parseHex(stroke.color);
  const depth = 1 - (0.299 * lr + 0.587 * lg + 0.114 * lb) / 255;
  const gran = P.granulation * ts * paperP.granulation * (0.25 + 0.75 * smoothstep(depth / 0.6));
  const edgeDk = P.edgeDarken * ts;
  // Pigment collects within ~this many px of the edge.
  const blurR = Math.max(3, Math.min(20, 2 + 0.1 * w0));
  const blurred = edgeDk > 0 ? blurMask(cov.data, bw, bh, blurR) : null;
  const sp = spreadA > 0.5 ? spreadTiles() : null;
  const blurWet = wetIn ? blurMask(cov.data, bw, bh, bleed) : null;
  const spw = wetIn ? spreadTiles() : null;
  // A finished watercolor or wet stroke leaves the paper wet for the rest of the step.
  const wetOut = wetMap && n === all.length && (P.blend === "multiply" || stroke.wet) ? new Uint8Array(bw * bh) : null;

  // Impasto: a height field (coverage × bristle density + lumps), lit from the upper left.
  // Big brushes (background washes) lay paint thin.
  const imp = P.impasto > 0 ? P.impasto * ts * (0.4 + 0.6 * clamp01(stroke.load)) * clamp01(1.5 - w0 / 200) : 0;
  let height: Float32Array | null = null;
  if (imp > 0.01) {
    height = new Float32Array(bw * bh);
    for (let py = 0; py < bh; py++) {
      const rowF = ((by + py + oy) & 255) * 256;
      for (let px = 0; px < bw; px++) {
        const i = py * bw + px;
        const c = cd0[i * 4];
        if (c === 0) continue;
        const ba = bri[i * 4 + 3] / 255;
        const R = (bri[i * 4] / 255) * ba + NEUTRAL * (1 - ba);
        const lump = mid[rowF + ((bx + px + ox + 61) & 255)];
        height[i] = (c / 255) * (0.35 + 0.65 * R * R + 0.25 * lump);
      }
    }
  }
  // Dry drawing media: the paper's peaks take the pigment. A soft, wide stroke
  // is a smudge (rubbed in): less tooth.
  // markK: 1 = a drawn mark (hard or thin), 0 = a smudge (soft and wide).
  const markK = smoothstep(stroke.hardness / 0.6 + (1 - clamp01(w0 / 100)));
  const dryTooth = P.dryTooth > 0 ? Math.min(1, P.dryTooth * ts) * (0.12 + 0.88 * markK) : 0;
  // A mark's opacity is how hard it is pressed; a smudge's is how much tone is rubbed in.
  const pressure = 1 - markK * 0.6 * (1 - stroke.opacity);
  const toothT = dryTooth > 0 ? (paper ?? (P.dryToothCoarse ? paperTile("cold") : fineToothTile())) : null;
  // Thin lines are pressed harder per pixel (and their antialiased coverage never reaches 1).
  const thinPress = 0.12 * (1 - clamp01((w0 - 2) / 8));
  const sox = (seed >>> 3) & 511;
  const soy = (seed >>> 13) & 511;

  // Ragged touch-down and lift-off (the lift-off only once the stroke is complete).
  const ends: RaggedEnd[] = [];
  const re0 = raggedEnd(stroke, all[0], -1, P, seed);
  if (re0) ends.push(re0);
  if (n === all.length && all.length > 1) {
    const re1 = raggedEnd(stroke, all[all.length - 1], 1, P, seed);
    if (re1) ends.push(re1);
  }

  const out = lctx.createImageData(bw, bh);
  const d = out.data;
  const cd = cov.data;
  for (let py = 0; py < bh; py++) {
    const gy = by + py;
    const rowF = ((gy + oy) & 255) * 256;
    const rowL = ((gy + oy) & 511) * 512;
    const rowL2 = ((gy + oy + 241) & 511) * 512;
    for (let px = 0; px < bw; px++) {
      const i = (py * bw + px) * 4;
      const gx = bx + px;
      // Mask position: displaced by the wandering edge for watercolor.
      let mx = px + 0.5;
      let my = py + 0.5;
      let c: number;
      if (sp) {
        const k = ((gy + soy) & 511) * 512 + ((gx + sox) & 511);
        // (Value noise clusters around 0.5: stretch it, then clamp.)
        mx += Math.max(-1, Math.min(1, (sp.sx[k] - 0.5) * 5)) * spreadA;
        my += Math.max(-1, Math.min(1, (sp.sy[k] - 0.5) * 5)) * spreadA;
        c = sampleMask(cd, bw, bh, mx, my);
      } else c = cd[i] / 255;
      // Wetness of the paper under this pixel (earlier strokes of this step).
      const wv = wetIn ? smoothstep(wetIn.data[gy * W + gx] / 255 / 0.6) : 0;
      if (c === 0 && wv === 0) continue; // stays transparent
      if (wetEdge > 0) c += wetEdge * (1 - wv) * (smoothstep(c / 0.6) - c);
      const c0 = c;
      for (const re of ends) c *= raggedKeep(re, gx + 0.5, gy + 0.5);
      if (wv > 0) {
        // Wet-in-wet: the paint spreads into the wet paint around it, with a
        // soft, feathery front (a widely blurred, noise-warped mask).
        const k = ((gy + soy + 211) & 511) * 512 + ((gx + sox + 307) & 511);
        const wx = px + 0.5 + Math.max(-1, Math.min(1, (spw!.sx[k] - 0.5) * 4)) * 0.45 * bleed;
        const wy = py + 0.5 + Math.max(-1, Math.min(1, (spw!.sy[k] - 0.5) * 4)) * 0.45 * bleed;
        // Feathery front: the threshold wanders a little at a finer scale.
        const fr = 0.8 + 0.4 * mid[rowF + ((gx + ox + 29) & 255)];
        const cw = smoothstep((sampleGrid(blurWet!, wx, wy) * fr - 0.08) / 0.32);
        c += wv * (cw - c);
      }
      if (c === 0) continue;
      const ba = bri[i + 3] / 255;
      const R = (bri[i] / 255) * ba + NEUTRAL * (1 - ba);
      const G = (bri[i + 1] / 255) * ba;
      const B = (bri[i + 2] / 255) * ba + 0.5 * (1 - ba);

      if (edge > 0 && c < 1) {
        const nz = mid[rowF + ((gx + ox) & 255)];
        c = clamp01(c + edge * (nz - 0.5) * 4 * c * (1 - c));
      }
      let a = c * R;
      // Depth of the paper valley under this pixel (0..1), canvas-fixed.
      const valley = paper ? paper[(gy & 511) * 512 + (gx & 511)] : 0;
      if (grain > 0) {
        // Dry paint sits on the peaks; wet paint pools in the valleys and thins on the peaks.
        const g = paper ? (wet ? 1 - valley : valley) : fine[rowF + ((gx + ox + 97) & 255)];
        // Paper tooth: grain bites deeper where there is little paint.
        a *= 1 - pgrain * g * g * (1.6 - 1.2 * R);
      }
      // A dry brush only touches the paper's peaks.
      if (tooth > 0 && R < 1) a *= 1 - tooth * clamp01((1 - R) * 2.5) * smoothstep((valley - 0.25) / 0.5);
      if (wash > 0) a *= 1 - wash * low[rowL + ((gx + ox) & 511)];
      if (toothT) {
        // Valleys deeper than the pressure reaches stay white (a faint mark = light pressure).
        const tv = toothT[(gy & 511) * 512 + (gx & 511)];
        const reach = 0.1 + thinPress + 1.2 * a * pressure;
        a *= 1 - dryTooth * (1 - smoothstep((reach - tv) / 0.18));
      }

      const m = G * mix2;
      let r = r1 + (r2 - r1) * m;
      let g = g1 + (g2 - g1) * m;
      let b = b1 + (b2 - b1) * m;
      const v = colorVar * (low[rowL2 + ((gx + ox + 173) & 511)] - 0.5) * 2 + bristleVar * (B - 0.5) * 2;
      if (v > 0) {
        r += (255 - r) * v;
        g += (255 - g) * v;
        b += (255 - b) * v;
      } else if (v < 0) {
        // Darken less than we lighten: dark streaks over light colours turn grey.
        const k = 1 + 0.6 * v;
        r *= k;
        g *= k;
        b *= k;
      }
      // Watercolor pigment density (1 = as mixed): more at the drying edge
      // and in the paper valleys, less on the peaks. Density ρ works like ρ
      // layers of the glaze: alpha 1 − (1 − a)^ρ, colour c·(c/255)^(ρ−1).
      let rho = 1;
      // (No dried rim where the paint bleeds into a wet wash.)
      if (blurred) rho += edgeDk * 3 * (1 - wv) * clamp01(c0 - sampleGrid(blurred, mx, my));
      if (gran > 0) rho += gran * ((paper ? valley : fine[rowF + ((gx + ox + 97) & 255)]) - 0.35) * 1.5;
      if (rho !== 1) {
        // 255·(v/255)^ρ from a table (ρ in steps of 1/RHO_STEPS).
        const row = Math.round((Math.min(RHO_MAX, Math.max(RHO_MIN, rho)) - RHO_MIN) * RHO_STEPS) << 8;
        const T = rhoTable();
        a = 1 - T[row + Math.round((1 - a) * 255)] / 255;
        r = T[row + (r | 0)];
        g = T[row + (g | 0)];
        b = T[row + (b | 0)];
      }
      if (height) {
        // Slope of the paint surface (over ±2 px); light from the upper left.
        const j = py * bw + px;
        const xa = px > 1 ? j - 2 : j - px;
        const xb = px < bw - 2 ? j + 2 : j + (bw - 1 - px);
        const ya = py > 1 ? j - 2 * bw : j - py * bw;
        const yb = py < bh - 2 ? j + 2 * bw : j + (bh - 1 - py) * bw;
        const sx = (height[xb] - height[xa]) / Math.max(1, ((xb - xa) | 0));
        const sy = (height[yb] - height[ya]) / Math.max(1, ((yb - ya) / bw) | 0);
        const lit = imp * IMPASTO_GAIN * (0.6 * sx + 0.8 * sy);
        if (lit > 0) {
          const k = Math.min(0.55, lit);
          r += (255 - r) * k;
          g += (255 - g) * k;
          b += (255 - b) * k;
        } else if (lit < 0) {
          const k = 1 + Math.max(-0.45, lit);
          r *= k;
          g *= k;
          b *= k;
        }
      }
      d[i] = r;
      d[i + 1] = g;
      d[i + 2] = b;
      d[i + 3] = a * 255;
      if (wetOut) wetOut[py * bw + px] = Math.round(smoothstep(c / 0.4) * 255);
    }
  }
  lctx.putImageData(out, 0, 0); // replaces the mask pixels
  return { layer, bx, by, bw, bh, pad, wet: wetOut };
}
