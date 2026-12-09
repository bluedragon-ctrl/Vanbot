import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ServerConfig } from "./config.js";

/**
 * The run log (RUN_LOG=true): everything needed to judge a run afterwards,
 * one JSON object per line. Layout under RUN_LOG_DIR:
 *
 *   <runId>.jsonl          a "run" header, then "step" and "event" lines
 *   <runId>/step-<n>.png   the canvas Claude saw at step n (grid included; step 0 = the draft, DRAFT_STEP)
 *   <runId>/draft.png      the scratch canvas with the draft painted (from step 1's transcript)
 *   <runId>/final.png      the canvas after the run (from the client's `end` event)
 *   prompts/<sha>.txt      long texts (system prompts, tool schemas, guides), stored once
 *
 * The MCP server writes mcp-<stamp>.jsonl (one per process) with the same
 * folders for its canvases. tools/analyze-runs.ts reads all of it.
 *
 * Logging never breaks painting: a write error is reported once and ignored.
 */
export interface RunLog {
  readonly enabled: boolean;
  readonly dir: string;
  /** Whether a run's file exists (its header was written). */
  has(runId: string): boolean;
  /** Append one record (a `ts` is added) to <name>.jsonl. */
  append(name: string, record: Record<string, unknown>): void;
  /** Save a base64 PNG (a data: prefix is tolerated) as <rel>; returns rel, or undefined if not written. */
  png(rel: string, data: string | Uint8Array): string | undefined;
  /** Store a long text once under prompts/; returns its reference, "prompts/<sha>.txt". */
  text(content: string): string;
}

/** A sortable id for a run or session: 20261209-143012-a1b2c3. */
export function newRunId(prefix = ""): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  return `${prefix}${stamp}-${randomBytes(3).toString("hex")}`;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

const DISABLED: RunLog = {
  enabled: false,
  dir: "",
  has: () => false,
  append: () => {},
  png: () => undefined,
  text: () => "",
};

export function createRunLog(c: Pick<ServerConfig, "RUN_LOG" | "RUN_LOG_DIR">): RunLog {
  if (!c.RUN_LOG) return DISABLED;
  const dir = c.RUN_LOG_DIR;
  const texts = new Set<string>();
  let failed = false;
  const guard = <T>(what: string, f: () => T): T | undefined => {
    try {
      return f();
    } catch (err) {
      if (!failed) console.warn(`[runlog] cannot write ${what} in ${dir}: ${(err as Error).message} (further errors are not reported)`);
      failed = true;
      return undefined;
    }
  };
  guard("the folder", () => mkdirSync(join(dir, "prompts"), { recursive: true }));
  console.log(`[runlog] logging runs to ${dir}`);

  return {
    enabled: true,
    dir,
    has: (runId) => existsSync(join(dir, `${runId}.jsonl`)),
    append(name, record) {
      guard(`${name}.jsonl`, () => appendFileSync(join(dir, `${name}.jsonl`), JSON.stringify({ ts: new Date().toISOString(), ...record }) + "\n"));
    },
    png(rel, data) {
      const bytes = typeof data === "string" ? Buffer.from(data.replace(/^data:image\/png;base64,/, ""), "base64") : data;
      return guard(rel, () => {
        const file = join(dir, rel);
        mkdirSync(join(file, ".."), { recursive: true });
        writeFileSync(file, bytes);
        return rel;
      });
    },
    text(content) {
      const ref = `prompts/${sha(content)}.txt`;
      if (!texts.has(ref)) {
        texts.add(ref);
        guard(ref, () => {
          const file = join(dir, ref);
          if (!existsSync(file)) writeFileSync(file, content);
        });
      }
      return ref;
    },
  };
}
