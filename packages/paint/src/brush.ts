import type { CanvasFactory, CanvasLike, Context2DLike } from "./canvas-types.js";
import { renderTexturedStroke, effectStamps, renderBristleTexture, type EffectStamp, type CanvasBounds, type RevealCache, type WetMap } from "./effects.js";
import type { MediumParams } from "./media.js";
import { maskScale, renderCoverage } from "./mask.js";
import { computeStamps } from "./sampling.js";
import type { BrushShape, SanitizedStroke } from "./schema.js";

/**
 * Stamping brush engine.
 *
 * For every stroke:
 * 1. Stamp positions are sampled at even arc-length spacing (see sampling.ts).
 * 2. A brush tip (shape, aspect, angle, hardness) is pre-rendered once as a
 *    coverage mask and scaled per stamp to the interpolated width.
 * 3. All stamps are combined at full strength on a temporary layer. Coverage
 *    is combined with "max" (via the `lighten` blend on a grey mask), so soft
 *    edges stay soft and overlapping stamps never build up dark blotches.
 * 4. The layer is coloured and composited onto the target with
 *    `globalAlpha = opacity`.
 *
 * No DOM globals: the caller passes the target context and a canvas factory,
 * so this also runs server-side with @napi-rs/canvas or skia-canvas.
 */

/** Largest tip mask we pre-render; bigger brushes scale this mask up. */
export const MAX_TIP_SIZE = 512;
const TIP_PADDING = 2;

export interface BrushTip {
  canvas: CanvasLike;
  /** Brush width (px) the mask was rendered for. */
  size: number;
}

type TipParams = Pick<SanitizedStroke, "shape" | "aspect" | "angle" | "hardness">;

const smoothstep = (t: number) => t * t * (3 - 2 * t);
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Coverage (0..1) of a brush tip at local tip coordinates (x, y), in px,
 * already rotated into the tip's frame. `hw`/`hh` are the half width/height.
 */
export function tipCoverage(
  shape: BrushShape,
  x: number,
  y: number,
  hw: number,
  hh: number,
  hardness: number,
): number {
  if (shape === "round" || shape === "ellipse") {
    const u = x / hw;
    const v = y / hh;
    const f = u * u + v * v;
    const r = Math.sqrt(f); // normalized radius: 0 at centre, 1 at the edge
    // Approximate distance to the ellipse edge in px: (1 - f) / |grad f|.
    const g = Math.hypot((2 * x) / (hw * hw), (2 * y) / (hh * hh));
    const edgeDist = g > 1e-9 ? (1 - f) / g : Math.min(hw, hh);
    const aa = clamp01(edgeDist + 0.5); // ~1px anti-aliased edge
    if (aa <= 0 || hardness >= 1) return aa;
    return aa * smoothstep(clamp01((1 - r) / (1 - hardness)));
  }
  // square / flat: separable falloff, which gives a blurred rectangle with
  // softly rounded corners (like a box blur of the hard shape).
  const dx = hw - Math.abs(x);
  const dy = hh - Math.abs(y);
  const aa = clamp01(dx + 0.5) * clamp01(dy + 0.5);
  if (aa <= 0 || hardness >= 1) return aa;
  const soft = (1 - hardness) * Math.min(hw, hh);
  return aa * smoothstep(clamp01(dx / soft)) * smoothstep(clamp01(dy / soft));
}

/** Render a brush tip coverage mask (grey on black, fully opaque). */
export function renderTip(factory: CanvasFactory, params: TipParams, size: number): BrushTip {
  const { shape, aspect, hardness } = params;
  const theta = (params.angle * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const hw = Math.max(0.5, size / 2);
  const hh = Math.max(0.5, (size * (shape === "flat" || shape === "ellipse" ? aspect : 1)) / 2);
  // Bounding box of the rotated tip.
  const ex = Math.abs(hw * cos) + Math.abs(hh * sin);
  const ey = Math.abs(hw * sin) + Math.abs(hh * cos);
  const w = Math.ceil(2 * ex) + 2 * TIP_PADDING;
  const h = Math.ceil(2 * ey) + 2 * TIP_PADDING;

  const canvas = factory(w, h);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas factory returned a canvas without a 2d context");
  const img = ctx.createImageData(w, h);
  const data = img.data;
  const cx = w / 2;
  const cy = h / 2;
  for (let py = 0; py < h; py++) {
    const dy = py + 0.5 - cy;
    for (let px = 0; px < w; px++) {
      const dx = px + 0.5 - cx;
      // Rotate into the tip's frame (inverse rotation).
      const lx = dx * cos + dy * sin;
      const ly = -dx * sin + dy * cos;
      const c = Math.round(tipCoverage(shape, lx, ly, hw, hh, hardness) * 255);
      const i = (py * w + px) * 4;
      data[i] = data[i + 1] = data[i + 2] = c;
      data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return { canvas, size };
}

function parseHex(color: string): [number, number, number] {
  const n = parseInt(color.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export interface BrushRenderer {
  /**
   * Render one stroke onto `ctx` (useful for stroke-by-stroke animation).
   * `progress` (0..1, default 1) renders only that fraction of the stroke's
   * stamps, from its start, so a stroke can be drawn gradually: restore the
   * canvas and render again with a larger progress for each frame.
   */
  renderStroke(ctx: Context2DLike, stroke: SanitizedStroke, progress?: number): void;
  /** Render several strokes in order. */
  renderStrokes(ctx: Context2DLike, strokes: Iterable<SanitizedStroke>): void;
  /**
   * Let all paint dry. Watercolor (and `wet`) strokes leave the paper wet
   * until this is called; `wet` strokes bleed into wet paint. Call it at the
   * start of every step (one `paint` call) and whenever the canvas is
   * replaced (undo, clear, load), so replays match the original.
   */
  dry(): void;
  /** Get (cached) tip mask for a stroke at a given reference size. */
  getTip(stroke: TipParams, size: number): BrushTip;
}

/** A tiny LRU map. */
function lru<V>(size: number) {
  const m = new Map<string, V>();
  return (key: string, make: () => V): V => {
    let v = m.get(key);
    if (v !== undefined) {
      m.delete(key);
    } else {
      v = make();
      if (m.size >= size) m.delete(m.keys().next().value!);
    }
    m.set(key, v);
    return v;
  };
}

/** Create a brush renderer with its own tip cache. */
export function createBrushRenderer(factory: CanvasFactory, cacheSize = 64): BrushRenderer {
  const tipCache = new Map<string, BrushTip>();
  // Per-stroke caches for textured media: animation re-renders the same
  // stroke every frame with a growing `progress`.
  const bristleCache = lru<CanvasLike>(16);
  const stampCache = lru<EffectStamp[]>(16);
  const bristles = (s: SanitizedStroke, P: MediumParams, seed: number) =>
    bristleCache(`${seed}|${s.medium}|${s.texture}`, () => renderBristleTexture(factory, s, P, seed));
  const effStamps = (s: SanitizedStroke, P: MediumParams, seed: number, b?: CanvasBounds) =>
    stampCache(`${seed}|${s.medium}|${s.texture}|${s.load}|${b ? `${b.width}x${b.height}` : ""}`, () =>
      effectStamps(s, P, seed, b),
    );

  // Wetness of the current step, sized to the canvas being painted.
  let wet: WetMap | null = null;
  const wetFor = (ctx: Context2DLike): WetMap => {
    const { width, height } = ctx.canvas;
    if (!wet || wet.width !== width || wet.height !== height) wet = { width, height, data: new Uint8Array(width * height) };
    return wet;
  };

  // Animation cache of the stroke being drawn gradually (one at a time).
  let revealSlot: { stroke: SanitizedStroke; W: number; H: number; version: number; cache: RevealCache } | null = null;
  const reveal = (stroke: SanitizedStroke, W: number, H: number, create: boolean): RevealCache | undefined => {
    const version = wet?.version ?? 0;
    const r = revealSlot;
    if (r && r.stroke === stroke && r.W === W && r.H === H && r.version === version) return r.cache;
    if (!create) return undefined;
    revealSlot = { stroke, W, H, version, cache: {} };
    return revealSlot.cache;
  };

  const getTip = (p: TipParams, size: number): BrushTip => {
    const key = `${p.shape}|${p.aspect.toFixed(3)}|${p.angle.toFixed(1)}|${p.hardness.toFixed(3)}|${size}`;
    let tip = tipCache.get(key);
    if (tip) {
      tipCache.delete(key); // refresh LRU position
    } else {
      tip = renderTip(factory, p, size);
      if (tipCache.size >= cacheSize) tipCache.delete(tipCache.keys().next().value!);
    }
    tipCache.set(key, tip);
    return tip;
  };

  const renderStroke = (ctx: Context2DLike, stroke: SanitizedStroke, progress = 1) => {
    if (stroke.opacity <= 0 || !(progress > 0)) return;
    if (stroke.medium && stroke.medium !== "digital") {
      const maxW = Math.max(stroke.width, stroke.widthEnd);
      const scale = maskScale(stroke);
      const tip = getTip(stroke, Math.min(MAX_TIP_SIZE, Math.max(1, Math.ceil(maxW / scale))));
      renderTexturedStroke(ctx, stroke, progress, { factory, tip, scale, bristles, stamps: effStamps, wet: wetFor(ctx), reveal });
      return;
    }
    const allStamps = computeStamps(stroke);
    const stamps =
      progress >= 1 ? allStamps : allStamps.slice(0, Math.max(1, Math.ceil(allStamps.length * progress)));
    const maxW = Math.max(stroke.width, stroke.widthEnd);
    // Big brushes are stamped at reduced resolution (see mask.ts).
    const scale = maskScale(stroke);
    const tipSize = Math.min(MAX_TIP_SIZE, Math.max(1, Math.ceil(maxW / scale)));
    const tip = getTip(stroke, tipSize);

    // Stamp rectangles (in target coordinates) and their bounding box.
    const W = ctx.canvas.width;
    const H = ctx.canvas.height;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const rects = stamps.map((s) => {
      const k = s.width / tip.size;
      const w = tip.canvas.width * k;
      const h = tip.canvas.height * k;
      const x = s.x - w / 2;
      const y = s.y - h / 2;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x + w > x1) x1 = x + w;
      if (y + h > y1) y1 = y + h;
      return { x, y, w, h };
    });
    const bx = Math.max(0, Math.floor(x0));
    const by = Math.max(0, Math.floor(y0));
    const bw = Math.min(W, Math.ceil(x1)) - bx;
    const bh = Math.min(H, Math.ceil(y1)) - by;
    if (bw <= 0 || bh <= 0) return; // completely off-canvas

    // 1. Coverage mask: max of all stamps (lighten on black).
    const rel = rects.map((r) => ({ x: r.x - bx, y: r.y - by, w: r.w, h: r.h }));
    const { layer, ctx: lctx, img } = renderCoverage(factory, tip.canvas, rel, bw, bh, scale, stroke);

    // 2. Turn the grey mask into the stroke colour with coverage as alpha.
    const d = img.data;
    const [cr, cg, cb] = parseHex(stroke.color);
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i];
      d[i] = cr;
      d[i + 1] = cg;
      d[i + 2] = cb;
      d[i + 3] = a;
    }
    lctx.globalCompositeOperation = "source-over";
    lctx.putImageData(img, 0, 0);

    // 3. Composite with the stroke's opacity.
    ctx.save();
    ctx.globalAlpha = stroke.opacity;
    ctx.globalCompositeOperation = "source-over";
    ctx.drawImage(layer, bx, by, bw, bh);
    ctx.restore();
  };

  return {
    renderStroke,
    renderStrokes(ctx, strokes) {
      for (const s of strokes) renderStroke(ctx, s);
    },
    dry() {
      if (wet) {
        wet.data.fill(0);
        wet.version = (wet.version ?? 0) + 1;
      }
      revealSlot = null;
    },
    getTip,
  };
}

const defaultRenderers = new WeakMap<CanvasFactory, BrushRenderer>();
function rendererFor(factory: CanvasFactory): BrushRenderer {
  let r = defaultRenderers.get(factory);
  if (!r) {
    r = createBrushRenderer(factory);
    defaultRenderers.set(factory, r);
  }
  return r;
}

/** Render one stroke (on dry paper: no wet-in-wet across calls). Tips are cached per canvas factory. */
export function renderStroke(
  ctx: Context2DLike,
  stroke: SanitizedStroke,
  factory: CanvasFactory,
  progress = 1,
): void {
  const r = rendererFor(factory);
  r.renderStroke(ctx, stroke, progress);
  r.dry();
}

/** Render several strokes in order, as one step (wet-in-wet within it; dry before and after). */
export function renderStrokes(
  ctx: Context2DLike,
  strokes: Iterable<SanitizedStroke>,
  factory: CanvasFactory,
): void {
  const r = rendererFor(factory);
  r.dry();
  r.renderStrokes(ctx, strokes);
  r.dry();
}

/** Fill the whole canvas with a background colour. */
export function fillBackground(ctx: Context2DLike, color: string): void {
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.restore();
}
