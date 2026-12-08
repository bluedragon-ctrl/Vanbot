import { z } from "zod";
import type { SanitizedStroke } from "@vanbot/paint";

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

/**
 * One earlier step of the current instruction, as the client keeps it: the
 * canvas image sent with that step and Claude's reply to it. The server turns
 * the list back into a conversation (Claude's `paint` call, then a tool result
 * with the next canvas), so a later step sees its own plan and strokes.
 */
export const StepTurnSchema = z.object({
  /** Base64 PNG of the canvas sent with that step. */
  image: z.string().min(1),
  /** Claude's reply content blocks, exactly as the server returned them. */
  assistant: z.array(z.record(z.string(), z.unknown())).min(1).max(64),
  /** Strokes painted in that step. */
  strokes: z.number().int().min(0),
  /** The reply was cut off at the output token limit. */
  cutOff: z.boolean().optional(),
  /** Notes from sanitizing that step's strokes (dropped, ignored or clamped input). */
  warnings: z.array(z.string().max(300)).max(200).optional(),
});
export type StepTurn = z.infer<typeof StepTurnSchema>;

export const PaintRequestSchema = z.object({
  instruction: z.string().min(1).max(4000),
  previousInstructions: z.array(z.string().max(4000)).max(200).default([]),
  /** Base64 PNG of the latest canvas (a data: URL prefix is tolerated). */
  image: z.string().min(1),
  step: z.number().int().min(1),
  totalStrokesSoFar: z.number().int().min(0).default(0),
  /**
   * The earlier steps of this instruction's conversation, oldest first. Empty
   * at step 1; may also be empty (or shorter than step − 1) when the client
   * started a fresh conversation to keep the request small.
   */
  transcript: z.array(StepTurnSchema).max(20).default([]),
  /** Style persona id (see STYLES); unknown or missing ids use the server default. */
  style: z.string().max(64).optional(),
  /** Medium chosen by the person (see MEDIA); replaces the style's default. Empty or unknown = the style's. */
  medium: z.string().max(32).optional(),
  /** Paper chosen by the person (see PAPERS); replaces PAPER_TEXTURE and the style's default. Empty or unknown = default. */
  paper: z.string().max(32).optional(),
});
export type PaintRequest = z.input<typeof PaintRequestSchema>;

export interface PaintUsage {
  input: number;
  output: number;
}

/**
 * `POST /api/paint` answers with newline-delimited JSON (one event per line):
 * Claude's plan and strokes as it writes them, then one `end` or `error` event.
 */
export type PaintEvent =
  | { type: "stroke"; stroke: SanitizedStroke }
  /** Claude's plan for this step (after step 1 it starts with its review of the canvas), once complete. Usually before the strokes. */
  | { type: "plan"; plan: string }
  | {
      type: "end";
      done: boolean;
      usage: PaintUsage;
      /** Claude's reply, to send back as the next step's transcript entry. Missing: start a fresh conversation. */
      turn?: { assistant: Record<string, unknown>[]; cutOff: boolean; warnings?: string[] };
    }
  | { type: "error"; error: string; status: number };

/** What a paint step yields while it streams: its plan and its strokes. */
export type PaintStreamItem = Extract<PaintEvent, { type: "stroke" | "plan" }>;

export interface ApiError {
  error: string;
}
