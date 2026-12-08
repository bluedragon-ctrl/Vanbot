import type { SanitizedStroke } from "@vanbot/shared";

/** One user instruction with the strokes of all its steps. */
export interface InstructionRecord {
  instruction: string;
  /** Style persona id used for this instruction. */
  style?: string;
  /** Medium and paper the person chose for it (absent = the artist's own). */
  medium?: string;
  paper?: string;
  steps: SanitizedStroke[][];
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
  instructions: { instruction: string; style?: string; medium?: string; paper?: string; strokes: unknown[]; steps: unknown[][] }[];
  background?: string;
}

/**
 * Accepts a VanBot stroke log, a plain array of strokes, or `{ strokes: [...] }`.
 * Strokes are returned raw; callers sanitize them.
 */
export function parseStrokeFile(json: unknown): ParsedStrokeFile {
  if (Array.isArray(json)) return { instructions: [{ instruction: "", strokes: json, steps: [json] }] };
  if (json && typeof json === "object") {
    const o = json as Record<string, unknown>;
    if (Array.isArray(o.instructions)) {
      const canvas = o.canvas as { background?: unknown } | undefined;
      return {
        background: typeof canvas?.background === "string" ? canvas.background : undefined,
        instructions: o.instructions.map((rec) => {
          const r = (rec ?? {}) as {
            instruction?: unknown;
            style?: unknown;
            medium?: unknown;
            paper?: unknown;
            steps?: unknown;
            strokes?: unknown;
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
          };
        }),
      };
    }
    if (Array.isArray(o.strokes)) return { instructions: [{ instruction: "", strokes: o.strokes, steps: [o.strokes] }] };
  }
  throw new Error("Unrecognized stroke file: expected an array of strokes or a VanBot stroke log");
}
