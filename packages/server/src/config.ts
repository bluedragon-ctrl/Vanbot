import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { z } from "zod";
import { DEFAULT_STYLE_ID, PAPERS, STYLES, type PublicConfig } from "@vanbot/shared";

const here = dirname(fileURLToPath(import.meta.url));
/** Repository root (works from both src/ and dist/). */
export const REPO_ROOT = resolve(here, "../../..");

dotenv.config({ path: resolve(REPO_ROOT, ".env"), quiet: true });

const bool = z
  .string()
  .trim()
  .toLowerCase()
  .transform((v) => ["1", "true", "yes", "on"].includes(v));
const int = (def: number, min: number, max: number) =>
  z.string().trim().default(String(def)).transform((v, ctx) => {
    const n = Number(v === "" ? def : v);
    if (!Number.isInteger(n) || n < min || n > max) {
      ctx.addIssue({ code: "custom", message: `must be an integer between ${min} and ${max}` });
      return z.NEVER;
    }
    return n;
  });

const EnvSchema = z.object({
  ANTHROPIC_API_KEY: z.string().trim().default(""),
  MODEL: z.string().trim().default("claude-haiku-5-5").transform((v) => v || "claude-haiku-5-5"),
  CANVAS_WIDTH: int(1024, 64, 4096),
  CANVAS_HEIGHT: int(1024, 64, 4096),
  BACKGROUND_COLOR: z
    .string()
    .trim()
    .default("#ffffff")
    .transform((v) => v || "#ffffff")
    .pipe(z.string().regex(/^#[0-9a-fA-F]{6}$/, "must be #rrggbb")),
  MAX_STROKES_PER_STEP: int(150, 1, 2000),
  MAX_STEPS_PER_INSTRUCTION: int(5, 1, 20),
  /** Steps before Claude's `done: true` counts (capped at MAX_STEPS_PER_INSTRUCTION). */
  MIN_STEPS_PER_INSTRUCTION: int(3, 1, 20),
  MAX_OUTPUT_TOKENS: int(16000, 256, 128000),
  GRID_OVERLAY: bool.default(true),
  THINKING_BUDGET: int(0, 0, 128000),
  /** output_config.effort; empty = the model's default (medium on Haiku 5.5 and Opus 5.5, high elsewhere). */
  EFFORT: z
    .string()
    .trim()
    .toLowerCase()
    .default("")
    .pipe(z.enum(["", "low", "medium", "high", "xhigh", "max"]))
    .transform((v) => (v === "" ? undefined : v)),
  PLAN_FIELD: bool.default(true),
  /**
   * Experimental: masters speak in their own voice. "remark" = a short remark
   * for the person after the strokes, never sent back to Claude (the plan is
   * unchanged); "review" = the review in the plan in the master's voice, "Now"
   * plain; "full" = the whole plan in the master's voice. The last two change
   * the reasoning itself.
   */
  MASTER_VOICE: z.string().trim().toLowerCase().default("off").transform((v) => v || "off").pipe(z.enum(["off", "remark", "review", "full"])),
  /** Experimental: "compact" = short stroke keys and the path as one point list (fewer output tokens). */
  STROKE_FORMAT: z.string().trim().toLowerCase().default("full").transform((v) => v || "full").pipe(z.enum(["full", "compact"])),
  /** Experimental: give each step a phase (sketch, big picture, details, detail fixes). */
  STEP_PHASES: bool.default(false),
  /** Before step 1, a discarded study on a scratch copy of the canvas, so Claude sees how its strokes look. */
  DRAFT_STEP: bool.default(false),
  /** Most strokes in the draft (a quick study, not a full painting). */
  DRAFT_MAX_STROKES: int(60, 1, 2000),
  ANIMATION_MS_PER_STROKE: int(25, 0, 5000),
  DEFAULT_STYLE: z
    .string()
    .trim()
    .toLowerCase()
    .default(DEFAULT_STYLE_ID)
    .transform((v) => v || DEFAULT_STYLE_ID)
    .pipe(z.enum(STYLES.map((s) => s.id) as [string, ...string[]])),
  /** Paper for every textured stroke; empty = the style persona's paper. */
  PAPER_TEXTURE: z
    .string()
    .trim()
    .toLowerCase()
    .default("")
    .pipe(z.enum(["", ...PAPERS]))
    .transform((v) => (v === "" ? undefined : v)),
  APP_PASSWORD: z.string().default(""),
  PORT: int(8787, 1, 65535),
  /**
   * Address the server listens on. Default 127.0.0.1: only this computer can
   * reach it. Set 0.0.0.0 (or ::) to open it to the network; then set APP_PASSWORD too.
   */
  HOST: z.string().trim().default("127.0.0.1").transform((v) => v || "127.0.0.1"),
  /** MCP server (Claude app as the painter): port of the live view; 0 = no live view. */
  MCP_LIVE_PORT: int(8790, 0, 65535),
  /** MCP server: folder for saved paintings, relative to the repo root unless absolute. */
  MCP_OUTPUT_DIR: z.string().trim().default("paintings").transform((v) => resolve(REPO_ROOT, v || "paintings")),
  /** Write every run (prompts, plans, strokes, tokens, canvases) to RUN_LOG_DIR for later analysis. */
  RUN_LOG: bool.default(false),
  /** Folder of the run log, relative to the repo root unless absolute. */
  RUN_LOG_DIR: z.string().trim().default("logs/runs").transform((v) => resolve(REPO_ROOT, v || "logs/runs")),
});

export type ServerConfig = z.output<typeof EnvSchema>;

function loadConfig(): ServerConfig {
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration in .env:\n${msg}`);
  }
  return parsed.data;
}

export const config = loadConfig();

export function publicConfig(c: ServerConfig = config): PublicConfig {
  return {
    canvasWidth: c.CANVAS_WIDTH,
    canvasHeight: c.CANVAS_HEIGHT,
    backgroundColor: c.BACKGROUND_COLOR.toLowerCase(),
    maxStrokesPerStep: c.MAX_STROKES_PER_STEP,
    maxStepsPerInstruction: c.MAX_STEPS_PER_INSTRUCTION,
    gridOverlay: c.GRID_OVERLAY,
    animationMsPerStroke: c.ANIMATION_MS_PER_STROKE,
    model: c.MODEL,
    passwordRequired: c.APP_PASSWORD !== "",
    defaultStyle: c.DEFAULT_STYLE,
    paperTexture: c.PAPER_TEXTURE,
    runLog: c.RUN_LOG,
    draftStep: c.DRAFT_STEP,
  };
}

/** Built client, served in production. */
export const CLIENT_DIST = resolve(REPO_ROOT, "packages/client/dist");
export const hasClientBuild = () => existsSync(resolve(CLIENT_DIST, "index.html"));
