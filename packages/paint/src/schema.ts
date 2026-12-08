import { z } from "zod";
import type { Medium } from "./media.js";
import type { Paper } from "./paper.js";

/**
 * Stroke schema shared by server (validation of Claude's tool output) and
 * client (rendering, loading saved stroke logs).
 *
 * Keep it extensible: new paint-effect fields (texture, bristles, wetness, ...)
 * should be added as optional fields with defaults in `sanitize.ts`.
 */

export const BRUSH_SHAPES = ["round", "square", "flat", "ellipse"] as const;
export type BrushShape = (typeof BRUSH_SHAPES)[number];

export type Point = [number, number];

/**
 * Most segments a stroke keeps; sanitizing drops the rest. Render cost grows
 * with path length, so one runaway stroke must not freeze the renderer.
 */
export const MAX_SEGMENTS = 64;

const num = z.number(); // zod 4 rejects NaN and +/-Infinity

export const PointSchema = z.tuple([num, num]);

export const SegmentSchema = z.object({
  c1: PointSchema.optional(),
  c2: PointSchema.optional(),
  end: PointSchema,
});

export const ColorSchema = z
  .string()
  .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, "color must be #rrggbb");

/**
 * The raw stroke as Claude (or a JSON file) provides it. Ranges are NOT
 * enforced here: out-of-range numbers are clamped by `sanitizeStrokes`.
 */
export const StrokeSchema = z.object({
  shape: z.enum(BRUSH_SHAPES).optional(),
  /** Required unless `erase` is set. */
  color: ColorSchema.optional(),
  opacity: num.optional(),
  width: num,
  widthEnd: num.optional(),
  aspect: num.optional(),
  angle: num.optional(),
  hardness: num.optional(),
  start: PointSchema,
  segments: z.array(SegmentSchema).optional(),
  // Paint effects (see media.ts). All optional; no medium = "digital" = flat
  // digital paint exactly as before effects existed.
  /** One of MEDIA; unknown names fall back to the default medium in sanitize. */
  medium: z.string().max(32).optional(),
  load: num.optional(),
  texture: num.optional(),
  color2: ColorSchema.optional(),
  /** Painted into still-wet paint of the same step (watercolor / ink): bleeds softly into it. */
  wet: z.boolean().optional(),
  /** Paper the stroke is painted on (see paper.ts); set by the server, not the model. */
  paper: z.string().max(32).optional(),
  /** Extra seed for the stroke's randomness (texture pattern). */
  seed: num.optional(),
  /**
   * Eraser: lifts paint back to the bare canvas. Shape, width, hardness and
   * opacity apply (opacity < 1 = partial lift); colour and medium are ignored.
   */
  erase: z.boolean().optional(),
});

export type Segment = z.infer<typeof SegmentSchema>;
export type Stroke = z.infer<typeof StrokeSchema>;

/** A stroke after sanitizing: every field filled in and within range. */
export interface SanitizedSegment {
  c1?: Point;
  c2?: Point;
  end: Point;
}

export interface SanitizedStroke {
  shape: BrushShape;
  color: string; // always "#rrggbb", lower case
  opacity: number; // 0..1
  width: number; // px, >= 1
  widthEnd: number; // px, >= 1
  aspect: number; // tip height / width, 0 < aspect <= 1
  angle: number; // degrees, 0..360
  hardness: number; // 0..1
  start: Point;
  segments: SanitizedSegment[];
  medium: Medium;
  load: number; // 0..1
  texture: number; // 0..1
  /** Second colour streaked in along the bristles ("#rrggbb"). */
  color2?: string;
  /** Wet-in-wet: bleeds into wet washes of the same step. Only watercolor and ink. */
  wet?: true;
  /** Paper tooth under the stroke; unset = "smooth". Not set on digital strokes. */
  paper?: Paper;
  /** Extra seed (integer). */
  seed?: number;
  /** Eraser stroke: painted as flat digital paint in the canvas background colour. */
  erase?: true;
}

export const DEFAULT_ASPECT: Record<BrushShape, number> = {
  round: 1,
  square: 1,
  flat: 0.25,
  ellipse: 0.5,
};
