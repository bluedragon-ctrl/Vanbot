import type { Point, SanitizedStroke } from "@vanbot/shared";

/** One user instruction with the strokes of all its steps. */
export interface InstructionRecord {
  instruction: string;
  /** Style persona id used for this instruction. */
  style?: string;
  /** Medium and paper the person chose for it (absent = the artist's own). */
  medium?: string;
  paper?: string;
  steps: SanitizedStroke[][];
  /** The painter's plan (and, after step 1, review) for each step that wrote one. */
  plans?: StepPlan[];
  /** A master's remark in its own voice for each step that wrote one (MASTER_VOICE=remark). */
  remarks?: StepPlan[];
  /** Id of the run that painted it, in the server's run log (RUN_LOG). */
  runId?: string;
}

/** The plan Claude wrote for one step of an instruction. */
export interface StepPlan {
  /** 1-based step number; 0 = the draft (study) before step 1. */
  step: number;
  text: string;
}

/** Format of "Save strokes" files. */
export interface StrokeLogFile {
  app: "vanbot";
  version: 1;
  canvas: { width: number; height: number; background: string };
  instructions: InstructionRecord[];
}

export interface ParsedStrokeFile {
  /** Instructions if the file is a full log, otherwise a single unnamed one. */
  instructions: {
    instruction: string;
    style?: string;
    medium?: string;
    paper?: string;
    strokes: unknown[];
    steps: unknown[][];
    plans?: StepPlan[];
    remarks?: StepPlan[];
  }[];
  /** The file is a full VanBot log: it replaces the painting. */
  log: boolean;
  /** The log's background colour ("#rrggbb"), if it has a valid one. */
  background?: string;
  /** The canvas size the log was painted on, if it records a valid one. */
  canvas?: { width: number; height: number };
}

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const isSize = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/**
 * Accepts a VanBot stroke log, a plain array of strokes, or `{ strokes: [...] }`.
 * Strokes are returned raw; callers sanitize them.
 */
export function parseStrokeFile(json: unknown): ParsedStrokeFile {
  if (Array.isArray(json)) return { log: false, instructions: [{ instruction: "", strokes: json, steps: [json] }] };
  if (json && typeof json === "object") {
    const o = json as Record<string, unknown>;
    if (Array.isArray(o.instructions)) {
      const canvas = (o.canvas ?? {}) as { width?: unknown; height?: unknown; background?: unknown };
      return {
        log: true,
        background: typeof canvas.background === "string" && HEX_COLOR.test(canvas.background) ? canvas.background : undefined,
        canvas: isSize(canvas.width) && isSize(canvas.height) ? { width: canvas.width, height: canvas.height } : undefined,
        instructions: o.instructions.map((rec) => {
          const r = (rec ?? {}) as {
            instruction?: unknown;
            style?: unknown;
            medium?: unknown;
            paper?: unknown;
            steps?: unknown;
            strokes?: unknown;
            plans?: unknown;
            remarks?: unknown;
          };
          const rawSteps = Array.isArray(r.steps) ? r.steps.filter((s): s is unknown[] => Array.isArray(s)) : [];
          const strokes = Array.isArray(r.strokes) ? r.strokes : rawSteps.flat();
          return {
            instruction: typeof r.instruction === "string" ? r.instruction : "",
            style: typeof r.style === "string" ? r.style : undefined,
            medium: typeof r.medium === "string" ? r.medium : undefined,
            paper: typeof r.paper === "string" ? r.paper : undefined,
            strokes,
            steps: Array.isArray(r.strokes) ? [r.strokes] : rawSteps,
            plans: parsePlans(r.plans),
            remarks: parsePlans(r.remarks),
          };
        }),
      };
    }
    if (Array.isArray(o.strokes)) return { log: false, instructions: [{ instruction: "", strokes: o.strokes, steps: [o.strokes] }] };
  }
  throw new Error("Unrecognized stroke file: expected an array of strokes or a VanBot stroke log");
}

/** Plans (or remarks) from a saved log; anything malformed is skipped. */
function parsePlans(raw: unknown): StepPlan[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const plans = raw.flatMap((p) => {
    const o = (p ?? {}) as { step?: unknown; text?: unknown };
    return typeof o.text === "string" && o.text.trim() && Number.isInteger(o.step) && (o.step as number) >= 0
      ? [{ step: o.step as number, text: o.text }]
      : [];
  });
  return plans.length ? plans : undefined;
}

/**
 * Strokes painted on another canvas size, moved onto this one: points scale
 * per axis, brush widths by the mean of the two factors.
 */
export function scaleStrokes(strokes: SanitizedStroke[], sx: number, sy: number): SanitizedStroke[] {
  const k = Math.sqrt(sx * sy);
  const p = (q: Point): Point => [q[0] * sx, q[1] * sy];
  return strokes.map((s) => ({
    ...s,
    width: s.width * k,
    widthEnd: s.widthEnd * k,
    start: p(s.start),
    segments: s.segments.map((seg) => ({ ...(seg.c1 ? { c1: p(seg.c1) } : {}), ...(seg.c2 ? { c2: p(seg.c2) } : {}), end: p(seg.end) })),
  }));
}
