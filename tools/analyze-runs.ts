/**
 * Summarizes the run log (RUN_LOG=true): one row per run, then totals per
 * group, so prompt or model changes can be compared afterwards.
 *
 * Usage: npm run analyze-runs -- [dir] [--by=artist|model|prompt|day|draft] [--csv=out.csv] [--since=2026-12-01]
 *   dir      the run log folder (default: logs/runs)
 *   --by     how to group the totals (default: artist); "prompt" groups by
 *            the system prompt version (the hash of its text); "draft" by
 *            whether the run painted a study first (DRAFT_STEP); "model"
 *            by model, thinking and effort (e.g. claude-haiku-5-5 disabled/high)
 *   --csv    also write one row per run (API runs and MCP instructions)
 *   --since  only runs from that day on
 *
 * Outcome proxies: "undone" = the person took the run back with Undo;
 * "kept" = they saved or exported a picture containing it; "stopped" /
 * "error" as the client reported. A run without an end event is "open"
 * (the browser was closed, or it is an MCP instruction).
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);
const opt = (k: string) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const dir = argv.find((a) => !a.startsWith("--")) ?? "logs/runs";
const by = (opt("by") ?? "artist") as "artist" | "model" | "prompt" | "day" | "draft";
const since = opt("since") ?? "";
const csvOut = opt("csv");

if (!existsSync(dir)) {
  console.error(`No run log at ${dir}. Set RUN_LOG=true in .env and paint something first.`);
  process.exit(1);
}

type Line = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Run {
  id: string;
  source: "api" | "mcp";
  day: string;
  artist: string;
  model: string;
  prompt: string;
  instruction: string;
  /** The run painted a draft (study) before step 1; not counted in steps and strokes. */
  draft: boolean;
  steps: number;
  strokes: number;
  dropped: number;
  warnings: number;
  /** All input tokens: uncached, cache reads and cache writes. */
  tokensIn: number;
  cacheRead: number;
  tokensOut: number;
  seconds: number;
  cutOffs: number;
  refusals: number;
  errors: number;
  outcome: "done" | "stopped" | "error" | "open";
  undone: boolean;
  kept: boolean;
}

const readLines = (file: string): Line[] =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as Line];
      } catch {
        return [];
      }
    });

const runs: Run[] = [];
const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));

for (const f of files) {
  const lines = readLines(join(dir, f));
  if (lines[0]?.type === "session") {
    mcpRuns(f.replace(/\.jsonl$/, ""), lines);
    continue;
  }
  const head = lines.find((l) => l.type === "run");
  if (!head) continue;
  const calls = lines.filter((l) => l.type === "step");
  const steps = calls.filter((l) => !l.draft);
  const events = lines.filter((l) => l.type === "event");
  const end = events.find((e) => e.action === "end");
  const sum = (k: (s: Line) => number | undefined, of = steps) => of.reduce((a, s) => a + (k(s) ?? 0), 0);
  const first = calls[0]?.ts ?? head.ts;
  const last = calls.at(-1)?.ts ?? first;
  runs.push({
    id: head.runId,
    source: "api",
    day: String(head.ts).slice(0, 10),
    artist: head.master ? `master:${head.master}` : head.style ?? "?",
    // Model plus the request setup, so thinking and effort variants compare.
    model: `${head.model ?? "?"} ${head.thinking ?? "?"}/${head.effort ?? "default"}`,
    prompt: (head.system ?? []).map((r: string) => r.slice(8, 14)).join("+") || "?",
    instruction: head.instruction ?? "",
    draft: calls.some((s) => s.draft),
    steps: steps.length,
    strokes: sum((s) => s.painted),
    dropped: sum((s) => s.dropped),
    warnings: sum((s) => s.warnings?.length),
    // Costs and problems include the draft.
    tokensIn: sum((s) => (s.usage ? s.usage.input + s.usage.cacheRead + s.usage.cacheWrite : 0), calls),
    cacheRead: sum((s) => s.usage?.cacheRead, calls),
    tokensOut: sum((s) => s.usage?.output, calls),
    // Calls run back to back: first call's start to last call's end.
    seconds: Math.round((Date.parse(last) - Date.parse(first) + (calls[0]?.durationMs ?? 0)) / 1000),
    cutOffs: calls.filter((s) => s.cutOff).length,
    refusals: calls.filter((s) => s.refusal).length,
    errors: calls.filter((s) => s.error && s.error.status !== 499).length,
    outcome: !end ? "open" : end.result?.error ? "error" : end.result?.stopped ? "stopped" : "done",
    undone: events.some((e) => e.action === "undo"),
    kept: events.some((e) => e.action === "save" || e.action === "export"),
  });
}

/** MCP sessions: one run per begin_instruction, made of the paint calls after it. */
function mcpRuns(session: string, lines: Line[]) {
  let cur: Run | undefined;
  let prompt = "?";
  for (const l of lines.filter((x) => x.type === "call")) {
    if (l.tool === "new_picture" && !l.isError) prompt = l.content?.find((c: Line) => String(c.text).startsWith("prompts/"))?.text.slice(8, 14) ?? prompt;
    if (l.tool === "begin_instruction" && !l.isError) {
      cur = {
        id: `${session}#${l.n}`,
        source: "mcp",
        day: String(l.ts).slice(0, 10),
        artist: l.style ?? "?",
        model: "claude-app",
        prompt,
        instruction: l.instruction ?? "",
        draft: false,
        steps: 0, strokes: 0, dropped: 0, warnings: 0, tokensIn: 0, cacheRead: 0, tokensOut: 0, seconds: 0,
        cutOffs: 0, refusals: 0, errors: 0, outcome: "open", undone: false, kept: false,
      };
      runs.push(cur);
    } else if (cur && l.tool === "paint") {
      if (l.isError) {
        cur.errors++;
        continue;
      }
      cur.steps++;
      const txt: string = l.content?.map((c: Line) => c.text ?? "").join("\n") ?? "";
      cur.strokes += Number(/(\d+) strokes? painted/.exec(txt)?.[1] ?? (Array.isArray(l.args?.strokes) ? l.args.strokes.length : 0));
      cur.seconds += Math.round((l.durationMs ?? 0) / 1000);
      if (l.finished) cur.outcome = "done";
    } else if (cur && l.tool === "undo" && !l.isError) cur.undone = true;
    else if (cur && l.tool === "save_picture" && !l.isError) cur.kept = true;
  }
}

const shown = runs.filter((r) => r.day >= since).sort((a, b) => a.id.localeCompare(b.id));
if (shown.length === 0) {
  console.log(`No runs in ${dir}${since ? ` since ${since}` : ""}.`);
  process.exit(0);
}

const pad = (v: unknown, n: number) => String(v).slice(0, n).padEnd(n);
const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : "-");
const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0);

console.log(`${shown.length} runs in ${dir}\n`);
console.log(`${pad("run", 26)} ${pad("artist", 16)} ${pad("instruction", 34)} steps strokes  in(k) out(k)  sec  warn outcome`);
for (const r of shown) {
  const flags = [r.outcome, r.draft && "draft", r.undone && "undone", r.kept && "kept", r.refusals && "refusal", r.cutOffs && "cutoff"].filter(Boolean).join(",");
  console.log(
    `${pad(r.id, 26)} ${pad(r.artist, 16)} ${pad(JSON.stringify(r.instruction), 34)} ${pad(r.steps, 5)} ${pad(r.strokes, 7)} ${pad((r.tokensIn / 1000).toFixed(1), 6)} ${pad((r.tokensOut / 1000).toFixed(1), 6)} ${pad(r.seconds, 4)} ${pad(r.warnings, 4)} ${flags}`,
  );
}

const key = (r: Run) => (by === "model" ? r.model : by === "prompt" ? `${r.source}:${r.prompt}` : by === "day" ? r.day : by === "draft" ? (r.draft ? "draft" : "no draft") : r.artist);
const groups = new Map<string, Run[]>();
for (const r of shown) groups.set(key(r), [...(groups.get(key(r)) ?? []), r]);
console.log(`\nBy ${by}:`);
console.log(`${pad(by, 24)} runs  avg-steps avg-strokes avg-in(k) avg-out(k) cache  warn/run undone kept  stopped error`);
for (const [k, rs] of [...groups].sort()) {
  const ins = rs.reduce((a, r) => a + r.tokensIn, 0);
  console.log(
    `${pad(k, 24)} ${pad(rs.length, 5)} ${pad((rs.reduce((a, r) => a + r.steps, 0) / rs.length).toFixed(1), 9)} ${pad(avg(rs.map((r) => r.strokes)), 11)} ${pad((avg(rs.map((r) => r.tokensIn)) / 1000).toFixed(1), 9)} ${pad((avg(rs.map((r) => r.tokensOut)) / 1000).toFixed(1), 10)} ${pad(pct(rs.reduce((a, r) => a + r.cacheRead, 0), ins), 6)} ${pad((rs.reduce((a, r) => a + r.warnings, 0) / rs.length).toFixed(1), 8)} ${pad(pct(rs.filter((r) => r.undone).length, rs.length), 6)} ${pad(pct(rs.filter((r) => r.kept).length, rs.length), 5)} ${pad(pct(rs.filter((r) => r.outcome === "stopped").length, rs.length), 7)} ${pct(rs.filter((r) => r.outcome === "error" || r.errors > 0).length, rs.length)}`,
  );
}

if (csvOut) {
  const cols = Object.keys(shown[0]) as (keyof Run)[];
  const cell = (v: unknown) => (typeof v === "string" && /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : String(v));
  writeFileSync(csvOut, [cols.join(","), ...shown.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\n") + "\n");
  console.log(`\nwrote ${shown.length} rows to ${csvOut}`);
}
