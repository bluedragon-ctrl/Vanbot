import type Anthropic from "@anthropic-ai/sdk";
import { MAX_SEGMENTS, MEDIA } from "@vanbot/shared";
import type { ServerConfig } from "./config.js";

export const PAINT_TOOL_NAME = "paint";

const point = (description: string) => ({
  type: "array",
  description,
  items: { type: "number" },
  minItems: 2,
  maxItems: 2,
});

/**
 * The compact stroke (STROKE_FORMAT=compact, see compact.ts in @vanbot/paint):
 * short keys for the common fields, width optionally [width, widthEnd], and
 * the path as one list of points. The rarer fields keep their full schema.
 */
function compactStrokeSchema(full: Record<string, Record<string, unknown>>) {
  const rare = ["medium", "load", "texture", "wet", "erase"] as const;
  return {
    type: "object",
    description: "A brush stroke in the compact format: short keys, the path as a list of points.",
    properties: {
      c: { type: "string", description: 'color "#rrggbb"; required unless erase is true' },
      w: {
        description: "width: brush size in px, or [width, widthEnd] for a linear taper",
        anyOf: [{ type: "number" }, { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 }],
      },
      p: {
        type: "array",
        minItems: 1,
        maxItems: MAX_SEGMENTS + 1,
        description: `path: first the start point [x, y]; then each item is a straight line to [x, y] or a cubic Bézier [c1x, c1y, c2x, c2y, x, y] (max ${MAX_SEGMENTS} after the start). Only the start point = a single stamp.`,
        items: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 6 },
      },
      s: { ...full.shape, description: 'shape: brush tip; default "round"' },
      o: { type: "number", description: "opacity 0..1, default 1" },
      h: { type: "number", description: "hardness: 0 = very soft edge, 1 = sharp edge (default)" },
      a: { type: "number", description: "aspect: tip height/width for flat (default 0.25) and ellipse (default 0.5)" },
      r: { type: "number", description: "angle: tip rotation in degrees, clockwise; default 0" },
      c2: { type: "string", description: 'color2: optional second "#rrggbb" on the brush, streaked in along the bristles' },
      ...Object.fromEntries(rare.map((k) => [k, full[k]])),
    },
    required: ["w", "p"],
  };
}

/** JSON schema of the `paint` tool (mirrors the zod stroke schema in @vanbot/shared). */
export function buildPaintTool(c: ServerConfig): Anthropic.Tool {
  const stroke = {
    type: "object",
    properties: {
      shape: { type: "string", enum: ["round", "square", "flat", "ellipse"], description: 'Brush tip; default "round".' },
      color: { type: "string", description: '"#rrggbb"; required unless erase is true' },
      opacity: { type: "number", description: "0..1, default 1" },
      width: { type: "number", description: "Brush size in px" },
      widthEnd: { type: "number", description: "Optional width at the end of the stroke (linear taper)" },
      aspect: { type: "number", description: "Tip height/width ratio for flat (default 0.25) and ellipse (default 0.5)" },
      angle: { type: "number", description: "Tip rotation in degrees, clockwise; default 0" },
      hardness: { type: "number", description: "0 = very soft edge, 1 = sharp edge (default)" },
      medium: { type: "string", enum: [...MEDIA], description: "Paint medium for this stroke; default: the call's medium, else the style's" },
      load: { type: "number", description: "0..1 paint on the brush; low = runs dry early (dry-brush tail). Default per medium" },
      texture: { type: "number", description: "0..1 strength of bristle streaks / grain / ragged edges. Default per style" },
      color2: { type: "string", description: 'Optional second "#rrggbb" loaded on the brush, streaked in along the bristles' },
      wet: {
        type: "boolean",
        description: "Watercolor / ink only: wet-in-wet, bleeds softly into watercolor painted earlier in this same call",
      },
      erase: {
        type: "boolean",
        description: "Eraser: lifts paint back to the bare canvas in the stroke's shape (color and medium are ignored; opacity below 1 lifts only part)",
      },
      start: point("[x, y] start point"),
      segments: {
        type: "array",
        maxItems: MAX_SEGMENTS,
        description: `Path as cubic Bézier segments from the previous point (max ${MAX_SEGMENTS}). Omit c1/c2 for a straight line. Omit or leave empty for a single stamp at start.`,
        items: {
          type: "object",
          properties: {
            c1: point("First control point [x, y]"),
            c2: point("Second control point [x, y]"),
            end: point("End point [x, y]"),
          },
          required: ["end"],
        },
      },
    },
    required: ["width", "start"],
  };

  const properties: Record<string, unknown> = {};
  const strokeItems = c.STROKE_FORMAT === "compact" ? compactStrokeSchema(stroke.properties) : stroke;
  if (c.PLAN_FIELD) {
    properties.plan = {
      type: "string",
      description: "Short plan: what this call paints, with rough coordinates, and a rough outline of the later steps; in later steps, first the review of the canvas, then the updated plan, then what this call paints.",
    };
  }
  properties.medium = {
    type: "string",
    enum: [...MEDIA],
    description: "Optional default medium for all strokes of this call that do not set their own. Give it before `strokes`.",
  };
  properties.strokes = {
    type: "array",
    description: `Brush strokes, painted in order (max ${c.MAX_STROKES_PER_STEP}).`,
    items: strokeItems,
  };
  properties.done = {
    type: "boolean",
    description: "true if the instruction is fulfilled; false to see the updated canvas and review or continue it in another step.",
  };

  return {
    name: PAINT_TOOL_NAME,
    // Stream the input as it is generated: without this the API buffers the
    // whole `strokes` parameter, and no stroke arrives before the last one.
    // The server parses complete strokes itself and sanitizes every one.
    eager_input_streaming: true,
    description:
      "Paint brush strokes onto the canvas. This is the only way to act. Each call is one step; set done to false to see the updated canvas and continue.",
    input_schema: {
      type: "object",
      properties,
      required: ["strokes", "done"],
    },
  };
}
