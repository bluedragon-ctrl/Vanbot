/**
 * Writes the full system prompt (base + style block) for every style to
 * <outDir>/system-<style>.md, e.g. for simulating VanBot with a subagent.
 * Usage: npm run dump-prompts -- <outDir> [maxSteps]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { STYLES } from "@vanbot/shared";
import { buildStylePrompt, buildSystemPrompt } from "../packages/server/src/prompt.js";

const outDir = process.argv[2] ?? "prompts";
const maxSteps = Number(process.argv[3] ?? 3);
mkdirSync(outDir, { recursive: true });
const cfg = {
  CANVAS_WIDTH: 1024, CANVAS_HEIGHT: 1024, BACKGROUND_COLOR: "#ffffff",
  MAX_STROKES_PER_STEP: 150, MAX_STEPS_PER_INSTRUCTION: maxSteps,
  GRID_OVERLAY: true, PLAN_FIELD: true,
} as Parameters<typeof buildSystemPrompt>[0];
const base = buildSystemPrompt(cfg, { toolForced: false });
for (const s of STYLES) {
  const style = buildStylePrompt(s);
  writeFileSync(`${outDir}/system-${s.id}.md`, style ? `${base}\n\n${style}` : base);
}
console.log(`wrote ${STYLES.length} prompts to ${outDir}/`);
