import type { CanvasFactory, CanvasLike } from "../canvas-types.js";
import type { MediumParams } from "../media.js";
import type { SanitizedStroke } from "../schema.js";
import type { RevealCache } from "./reveal.js";
import type { CanvasBounds, EffectStamp } from "./stamps.js";
import type { WetMap } from "./watercolor.js";

export type { CanvasBounds, EffectStamp, RevealCache, WetMap };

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
