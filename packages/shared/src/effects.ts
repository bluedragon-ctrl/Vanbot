import type { CanvasFactory, CanvasLike, Context2DLike } from "./canvas-types.js";
import { MEDIUM_PARAMS, type MediumParams } from "./media.js";
import { fbm1D, hashString, mulberry32, noiseTile, valueNoise1D } from "./noise.js";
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
  return out;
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

/** Shared canvas-fixed noise tiles (fine grain, mid-size edge noise, large blotches). */
const tiles = () => ({
  fine: noiseTile(256, 2, 11, 2),
  mid: noiseTile(256, 10, 37, 2),
  low: noiseTile(512, 128, 23, 3),
});

export interface TexturedRenderDeps {
  factory: CanvasFactory;
  /** Coverage tip mask (grey on black) for the stroke at a reference size. */
  tip: { canvas: CanvasLike; size: number };
  /** Cached bristle texture for the stroke. */
  bristles: (stroke: SanitizedStroke, P: MediumParams, seed: number) => CanvasLike;
  /** Cached effect stamps for the stroke. */
  stamps: (stroke: SanitizedStroke, P: MediumParams, seed: number, bounds?: CanvasBounds) => EffectStamp[];
}

function parseHex(color: string): [number, number, number] {
  const n = parseInt(color.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Render a stroke with paint effects. See the module comment. */
export function renderTexturedStroke(ctx: Context2DLike, stroke: SanitizedStroke, progress: number, deps: TexturedRenderDeps): void {
  const P = MEDIUM_PARAMS[stroke.medium];
  const seed = strokeSeed(stroke);
  const all = deps.stamps(stroke, P, seed, { width: ctx.canvas.width, height: ctx.canvas.height });
  const n = progress >= 1 ? all.length : Math.max(1, Math.ceil(all.length * progress));
  const tip = deps.tip;

  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const rects: { x: number; y: number; w: number; h: number }[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const s = all[i];
    const k = s.width / tip.size;
    const w = tip.canvas.width * k;
    const h = tip.canvas.height * k;
    const x = s.x - w / 2;
    const y = s.y - h / 2;
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x + w > x1) x1 = x + w;
    if (y + h > y1) y1 = y + h;
    rects[i] = { x, y, w, h };
  }
  const bx = Math.max(0, Math.floor(x0));
  const by = Math.max(0, Math.floor(y0));
  const bw = Math.min(W, Math.ceil(x1)) - bx;
  const bh = Math.min(H, Math.ceil(y1)) - by;
  if (bw <= 0 || bh <= 0) return;

  // 1. Coverage mask (max of all stamps).
  const layer = deps.factory(bw, bh);
  const lctx = layer.getContext("2d");
  if (!lctx) throw new Error("canvas factory returned a canvas without a 2d context");
  lctx.fillStyle = "#000000";
  lctx.fillRect(0, 0, bw, bh);
  lctx.globalCompositeOperation = "lighten";
  lctx.imageSmoothingEnabled = true;
  for (const r of rects) lctx.drawImage(tip.canvas, r.x - bx, r.y - by, r.w, r.h);
  const cov = lctx.getImageData(0, 0, bw, bh);

  // 2. Bristle layer: strips rotated to the path, latest stamp on top.
  const tex = deps.bristles(stroke, P, seed);
  const blayer = deps.factory(bw, bh);
  const bctx = blayer.getContext("2d");
  if (!bctx) throw new Error("canvas factory returned a canvas without a 2d context");
  bctx.imageSmoothingEnabled = true;
  const texH = tex.height;
  for (let i = 0; i < n; i++) {
    const s = all[i];
    const across = s.across;
    const c = Math.cos(s.dir);
    const sn = Math.sin(s.dir);
    bctx.setTransform(c, sn, -sn, c, s.x - bx, s.y - by);
    const col = s.level * LEVEL_COLS;
    // Caps (first / last stamp, sharp turns): an opaque extension, then the feathered strip.
    if (s.back > s.half) bctx.drawImage(tex, col + 2, 0, LEVEL_COLS - 4, texH, -s.back, -across / 2, s.back, across);
    if (s.ahead > s.half) bctx.drawImage(tex, col + 2, 0, LEVEL_COLS - 4, texH, 0, -across / 2, s.ahead, across);
    bctx.drawImage(tex, col, 0, LEVEL_COLS, texH, -s.half, -across / 2, 2 * s.half, across);
  }
  bctx.setTransform(1, 0, 0, 1, 0, 0);
  const bri = bctx.getImageData(0, 0, bw, bh).data;

  // 3. Per pixel: colour and alpha.
  const ts = textureScale(stroke.texture);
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
      let c = cd[i] / 255;
      if (c === 0) continue; // stays transparent
      const gx = bx + px;
      const ba = bri[i + 3] / 255;
      const R = (bri[i] / 255) * ba + NEUTRAL * (1 - ba);
      const G = (bri[i + 1] / 255) * ba;
      const B = (bri[i + 2] / 255) * ba + 0.5 * (1 - ba);

      if (edge > 0 && c < 1) {
        const nz = mid[rowF + ((gx + ox) & 255)];
        c = clamp01(c + edge * (nz - 0.5) * 4 * c * (1 - c));
      }
      let a = c * R;
      if (grain > 0) {
        const g = fine[rowF + ((gx + ox + 97) & 255)];
        // Paper tooth: grain bites deeper where there is little paint.
        a *= 1 - grain * g * g * (1.6 - 1.2 * R);
      }
      if (wash > 0) a *= 1 - wash * low[rowL + ((gx + ox) & 511)];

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
      d[i] = r;
      d[i + 1] = g;
      d[i + 2] = b;
      d[i + 3] = a * 255;
    }
  }
  lctx.putImageData(out, 0, 0); // replaces the mask pixels

  ctx.save();
  ctx.globalAlpha = stroke.opacity;
  ctx.globalCompositeOperation = "source-over";
  ctx.drawImage(layer, bx, by, bw, bh);
  ctx.restore();
}
