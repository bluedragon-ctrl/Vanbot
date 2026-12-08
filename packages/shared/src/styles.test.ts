import { describe, expect, it } from "vitest";
import { FIGURE_APPROACHES, FIGURE_GUIDANCE } from "./figures.js";
import { MEDIA } from "@vanbot/paint";
import { STYLES, DEFAULT_STYLE_ID, findStyle } from "./styles.js";

describe("artists (style personas)", () => {
  it("have unique ids and include the default", () => {
    expect(new Set(STYLES.map((s) => s.id)).size).toBe(STYLES.length);
    expect(findStyle(DEFAULT_STYLE_ID)).toBeDefined();
  });

  it("each pick a known medium and a figure approach with guidance", () => {
    for (const s of STYLES) {
      expect(MEDIA).toContain(s.defaultMedium);
      expect(FIGURE_APPROACHES).toContain(s.figures);
      expect(FIGURE_GUIDANCE[s.figures].length).toBeGreaterThan(200);
    }
  });

  it("use every figure approach", () => {
    expect(new Set(STYLES.map((s) => s.figures))).toEqual(new Set(FIGURE_APPROACHES));
  });
});
