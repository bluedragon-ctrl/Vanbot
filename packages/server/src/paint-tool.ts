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
    items: stroke,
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
