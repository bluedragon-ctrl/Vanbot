/**
 * Writes the full system prompt (base + artist/medium block) for every artist
 * in its own medium to <outDir>/system-<artist>.md, e.g. for simulating
 * VanBot with a subagent. With "all" as the third argument it also writes
 * every artist × medium pair to <outDir>/system-<artist>-<medium>.md.
 * Usage: npm run dump-prompts -- <outDir> [maxSteps] [all]
 * STROKE_FORMAT=compact in the environment writes the compact-format prompts.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { MEDIA, STYLES } from "@vanbot/shared";
import { buildPaintingPrompt, buildSystemPrompt } from "../packages/server/src/prompt.js";

const outDir = process.argv[2] ?? "prompts";
const maxSteps = Number(process.argv[3] ?? 5);
const matrix = process.argv[4] === "all";
mkdirSync(outDir, { recursive: true });
const cfg = {
  CANVAS_WIDTH: 1024, CANVAS_HEIGHT: 1024, BACKGROUND_COLOR: "#ffffff",
  MAX_STROKES_PER_STEP: 150, MAX_STEPS_PER_INSTRUCTION: maxSteps, MIN_STEPS_PER_INSTRUCTION: 3,
  GRID_OVERLAY: true, PLAN_FIELD: true, STROKE_FORMAT: process.env.STROKE_FORMAT === "compact" ? "compact" : "full",
} as Parameters<typeof buildSystemPrompt>[0];
const base = buildSystemPrompt(cfg, { toolForced: false });
let n = 0;
for (const s of STYLES) {
  writeFileSync(`${outDir}/system-${s.id}.md`, `${base}\n\n${buildPaintingPrompt(s)}`);
  n++;
  if (!matrix) continue;
  for (const m of MEDIA) {
    if (m === s.defaultMedium) continue;
    writeFileSync(`${outDir}/system-${s.id}-${m}.md`, `${base}\n\n${buildPaintingPrompt(s, m)}`);
    n++;
  }
}
console.log(`wrote ${n} prompts to ${outDir}/`);
