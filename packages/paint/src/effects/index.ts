import type { Context2DLike } from "../canvas-types.js";
import { MEDIUM_PARAMS } from "../media.js";
import type { SanitizedStroke } from "../schema.js";
import { commitWet, compositeLayer, paintLayer, type PaintedLayer } from "./layer.js";
import { revealFrame } from "./reveal.js";
import { strokeSeed } from "./stamps.js";
import type { TexturedRenderDeps } from "./types.js";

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
 *
 * Modules: stamps.ts (effect stamps), bristles.ts (bristle texture and
 * layer), ragged.ts (ragged ends), watercolor.ts, impasto.ts, grid.ts (blur
 * and sampling), layer.ts (one stroke painted on its own layer, the per-pixel
 * pass) and reveal.ts (animation frames).
 */

export { renderBristleTexture, DRY_LEVELS } from "./bristles.js";
export { effectStamps, strokeSeed } from "./stamps.js";
export { whiteCover } from "./watercolor.js";
export type { PaintedLayer } from "./layer.js";
export type { CanvasBounds, EffectStamp, RevealCache, TexturedRenderDeps, WetMap } from "./types.js";

/**
 * Render a stroke with paint effects. See the module comment. Returns the
 * painted layer when the whole stroke was painted (progress ≥ 1), else null.
 */
export function renderTexturedStroke(ctx: Context2DLike, stroke: SanitizedStroke, progress: number, deps: TexturedRenderDeps): PaintedLayer | null {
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
    if (!L) return null;
    compositeLayer(ctx, stroke, P, L.layer, L);
    if (L.wet && wet) commitWet(wet, L);
    return progress >= 1 ? L : null;
  }
  revealFrame(ctx, stroke, P, all, Math.max(1, Math.ceil(all.length * progress)), seed, deps);
  return null;
}
