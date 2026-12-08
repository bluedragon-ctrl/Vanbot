/**
 * One real paint call against the Anthropic API, for checking the setup:
 *   npm run smoke -w @vanbot/server -- "paint a red sun over a blue sea"
 * Uses the settings in .env (MODEL, THINKING_BUDGET, ...). Costs one request.
 */
import { collectPaint, createPainter } from "./claude.js";
import { config } from "./config.js";
import { blankPng } from "./png.js";

const instruction = process.argv.slice(2).join(" ") || "paint a red sun over a blue sea";
const painter = createPainter(config);
const t0 = Date.now();
const res = await collectPaint(
  painter.paint({
    instruction,
    previousInstructions: [],
    imageBase64: blankPng(config.CANVAS_WIDTH, config.CANVAS_HEIGHT, config.BACKGROUND_COLOR).toString("base64"),
    step: 1,
    totalStrokesSoFar: 0,
  }),
).catch((err: Error) => {
  console.error(`\nSmoke test failed: ${err.message}`);
  process.exit(1);
});
console.log(`\n${res.strokes.length} strokes (streamed), done=${res.done}, usage=${JSON.stringify(res.usage)}, ${Date.now() - t0} ms`);
if (res.plan) console.log("plan:", res.plan);
console.log("first strokes:", JSON.stringify(res.strokes.slice(0, 3)));
