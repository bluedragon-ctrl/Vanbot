import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compactStroke, expandCompactStroke } from "./compact.js";
import { sanitizeStroke } from "./sanitize.js";
import type { Stroke } from "./schema.js";

const opts = { canvasWidth: 1024, canvasHeight: 1024, background: "#ffffff" };

describe("compact stroke format", () => {
  it("expands short keys, a taper and a mixed path", () => {
    const full = expandCompactStroke({
      c: "#e76f51",
      w: [6, 2],
      h: 0.5,
      s: "flat",
      a: 0.2,
      r: 45,
      o: 0.8,
      c2: "#ffffff",
      texture: 0.3,
      p: [[100, 500], [200, 400, 300, 600, 400, 500], [700, 500]],
    });
    expect(full).toEqual({
      color: "#e76f51",
      width: 6,
      widthEnd: 2,
      hardness: 0.5,
      shape: "flat",
      aspect: 0.2,
      angle: 45,
      opacity: 0.8,
      color2: "#ffffff",
      texture: 0.3,
      start: [100, 500],
      segments: [{ c1: [200, 400], c2: [300, 600], end: [400, 500] }, { end: [700, 500] }],
    });
  });

  it("treats a one-point path as a stamp", () => {
    expect(expandCompactStroke({ c: "#000000", w: 10, p: [[5, 6]] })).toEqual({ color: "#000000", width: 10, start: [5, 6] });
  });

  it("passes long keys through and prefers them over short ones", () => {
    const raw = { color: "#111111", c: "#222222", width: 4, start: [1, 2], segments: [{ end: [3, 4] }] };
    expect(expandCompactStroke(raw)).toEqual({ color: "#111111", width: 4, start: [1, 2], segments: [{ end: [3, 4] }] });
  });

  it("skips bad path items with a warning", () => {
    const warnings: string[] = [];
    const out = expandCompactStroke({ c: "#000000", w: 3, p: [[0, 0], [1, 2, 3], [10, 10]] }, (m) => warnings.push(m));
    expect(out).toEqual({ color: "#000000", width: 3, start: [0, 0], segments: [{ end: [10, 10] }] });
    expect(warnings).toEqual(["p item 2 skipped: needs [x, y] or [c1x, c1y, c2x, c2y, x, y]"]);
  });

  it("leaves a stroke without a start to sanitizing, which drops it", () => {
    const warnings: string[] = [];
    const out = expandCompactStroke({ c: "#000000", w: 3, p: [] }, (m) => warnings.push(m));
    expect(sanitizeStroke(out, opts)).toBeNull();
    expect(warnings).toHaveLength(1);
  });

  it("round-trips every example stroke file to the same sanitized strokes", () => {
    const dir = resolve(__dirname, "../../../examples/sonnet-tests");
    let count = 0;
    for (const file of readdirSync(dir)) {
      const json = JSON.parse(readFileSync(resolve(dir, file), "utf8"));
      for (const stroke of (Array.isArray(json) ? json : json.strokes) as Stroke[]) {
        const again = expandCompactStroke(JSON.parse(JSON.stringify(compactStroke(stroke))));
        expect(sanitizeStroke(again, opts)).toEqual(sanitizeStroke(stroke, opts));
        count++;
      }
    }
    expect(count).toBeGreaterThan(100);
  });
});
