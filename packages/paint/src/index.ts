/**
 * @vanbot/paint: the public API. Everything not exported here (effect passes,
 * masks, noise, tile caches) is internal and may change freely.
 */

// Stroke format and sanitizing.
export {
  BRUSH_SHAPES,
  ColorSchema,
  DEFAULT_ASPECT,
  MAX_SEGMENTS,
  PointSchema,
  SegmentSchema,
  StrokeSchema,
  type BrushShape,
  type Point,
  type SanitizedSegment,
  type SanitizedStroke,
  type Segment,
  type Stroke,
} from "./schema.js";
export { MIN_ASPECT, WET_MEDIA, sanitizeStroke, sanitizeStrokes, type SanitizeOptions, type SanitizeResult } from "./sanitize.js";
export { compactStroke, expandCompactStroke } from "./compact.js";
export { computeStamps, pathLength, type Stamp } from "./sampling.js";

// Rendering.
export {
  createBrushRenderer,
  fillBackground,
  renderStroke,
  renderStrokes,
  type BrushRenderer,
  type BrushTip,
} from "./brush.js";
export type * from "./canvas-types.js";

// Media and papers.
export { DEFAULT_MEDIUM, MEDIA, MEDIUM_PARAMS, isMedium, type Medium, type MediumParams } from "./media.js";
export { DEFAULT_PAPER, PAPERS, PAPER_PARAMS, isPaper, type Paper, type PaperParams } from "./paper.js";

// Paint surface and the finishing pass (lit relief, canvas or paper ground).
export { SURFACE_BODY, cloneSurface, createSurface, type SurfaceMap } from "./surface.js";
export { defaultGround, finishPainting, finishPixels, type FinishOptions, type Ground } from "./finish.js";
