import { z } from "zod";
import type { SanitizedStroke } from "./schema.js";

/** Settings the server exposes to the client via GET /api/config. */
export interface PublicConfig {
  canvasWidth: number;
  canvasHeight: number;
  backgroundColor: string;
  maxStrokesPerStep: number;
  maxStepsPerInstruction: number;
  gridOverlay: boolean;
  animationMsPerStroke: number;
  model: string;
  passwordRequired: boolean;
  /** Style persona selected by default (DEFAULT_STYLE). */
  defaultStyle: string;
  /** Server-wide paper (PAPER_TEXTURE), if set; otherwise each style's default paper. */
  paperTexture?: string;
}

export const PaintRequestSchema = z.object({
  instruction: z.string().min(1).max(4000),
  previousInstructions: z.array(z.string().max(4000)).max(200).default([]),
  /** Base64 PNG of the latest canvas (a data: URL prefix is tolerated). */
  image: z.string().min(1),
  step: z.number().int().min(1),
  totalStrokesSoFar: z.number().int().min(0).default(0),
  /** Style persona id (see STYLES); unknown or missing ids use the server default. */
  style: z.string().max(64).optional(),
  /** Medium chosen by the person (see MEDIA); replaces the style's default. Empty or unknown = the style's. */
  medium: z.string().max(32).optional(),
  /** Paper chosen by the person (see PAPERS); replaces PAPER_TEXTURE and the style's default. Empty or unknown = default. */
  paper: z.string().max(32).optional(),
});
export type PaintRequest = z.input<typeof PaintRequestSchema>;

export interface PaintResponse {
  strokes: SanitizedStroke[];
  done: boolean;
  usage: { input: number; output: number };
}

export interface ApiError {
  error: string;
}
