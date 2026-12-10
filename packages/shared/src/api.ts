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
  /** RUN_LOG is on: the client reports how each run ended (POST /api/runlog). */
  runLog?: boolean;
  /** DRAFT_STEP is on: before step 1 the client asks for a discarded study (`draft: true`). */
  draftStep?: boolean;
}

/** Id of one instruction's run in the run log (also its file name). */
export const RunIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);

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
  /**
   * The turn was the draft (study) before step 1: its strokes went onto a
   * scratch copy of the canvas, not the real one. Only the first turn may be one.
   */
  draft: z.boolean().optional(),
  /** Draft turns: base64 PNG of the scratch canvas with the draft painted (grid as sent to Claude). */
  draftImage: z.string().min(1).optional(),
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
  /** Run log: the id of this instruction's run (the same for all its steps). */
  runId: RunIdSchema.optional(),
  /** Run log: the id of the picture the run paints on. */
  pictureId: RunIdSchema.optional(),
  /**
   * Paint the draft (DRAFT_STEP): a quick study on a scratch copy of the
   * canvas, before step 1. Send with step 1 and an empty transcript; the
   * reply goes back as the first transcript turn, with `draft` and `draftImage`.
   */
  draft: z.boolean().optional(),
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
  /** A master's short remark in its own voice for the person (MASTER_VOICE=remark), after its strokes. Never sent back to Claude. */
  | { type: "remark"; remark: string }
  | {
      type: "end";
      done: boolean;
      usage: PaintUsage;
      /**
       * Claude's strokes painted in this step, counted as Claude wrote them: a
       * master's seal is one, though it arrives as several stroke events.
       */
      strokes?: number;
      /** Claude's reply, to send back as the next step's transcript entry. Missing: start a fresh conversation. */
      turn?: { assistant: Record<string, unknown>[]; cutOff: boolean; warnings?: string[] };
    }
  | { type: "error"; error: string; status: number };

/** What a paint step yields while it streams: its plan and its strokes. */
export type PaintStreamItem = Extract<PaintEvent, { type: "stroke" | "plan" | "remark" }>;

export interface ApiError {
  error: string;
}

/**
 * `POST /api/runlog`: what became of runs, for the run log. `end` comes once
 * per run with the finished canvas; the others are the person's reactions
 * (Undo took the runs back; Save or Export kept the picture they made).
 */
export const RunLogEventSchema = z.object({
  runIds: z.array(RunIdSchema).min(1).max(200),
  action: z.enum(["end", "undo", "save", "export"]),
  /** `end`: base64 PNG of the canvas after the run, without the grid. */
  image: z.string().min(1).optional(),
  /** `end`: how the run went, as the client saw it. */
  result: z
    .object({
      strokes: z.number().int().min(0),
      steps: z.number().int().min(0),
      stopped: z.boolean(),
      error: z.string().max(2000).nullable(),
      usageIn: z.number().int().min(0),
      usageOut: z.number().int().min(0),
    })
    .optional(),
});
export type RunLogEvent = z.infer<typeof RunLogEventSchema>;
