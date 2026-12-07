import { createCanvas } from "@napi-rs/canvas";
import { createBrushRenderer, sanitizeStrokes } from "./dist/index.js";
const r = createBrushRenderer((w, h) => createCanvas(w, h));
const c = createCanvas(1024, 1024); const ctx = c.getContext("2d");
const mk = (m, extra={}) => sanitizeStrokes([{ medium: m, color: "#4060a0", width: 1000, hardness: 0.5, start: [-50, 500], segments: [{ end: [1074, 520] }], ...extra }], { canvasWidth: 1024, canvasHeight: 1024 }).strokes[0];
const wide = (m, extra={}) => sanitizeStrokes([{ medium: m, color: "#4060a0", width: 300, shape: "flat", aspect: 0.5, angle: 90, start: [-50, 200], segments: [{ c1: [300, 100], c2: [700, 400], end: [1074, 300] }], ...extra }], { canvasWidth: 1024, canvasHeight: 1024 }).strokes[0];
const cases = process.argv[2] ? [process.argv[2]] : ["digital", "oil", "watercolor", "pastel"];
for (const m of cases) for (const [n, s] of [["1000", mk(m)], ["300", wide(m)], ["1000p", mk(m, { paper: "cold" })]]) {
  for (let i = 0; i < 2; i++) r.renderStroke(ctx, s, 0.5);
  const t = performance.now(); for (let i = 0; i < 8; i++) r.renderStroke(ctx, s, 0.3 + i * 0.1); console.log(m, n, ((performance.now() - t) / 8).toFixed(1), "ms/frame");
}
