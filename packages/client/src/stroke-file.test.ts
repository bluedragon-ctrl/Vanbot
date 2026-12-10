import { describe, expect, it } from "vitest";
import type { SanitizedStroke } from "@vanbot/shared";
import { parseStrokeFile, scaleStrokes } from "./stroke-file.js";

describe("parseStrokeFile", () => {
  it("marks a full log and keeps a valid background and canvas size", () => {
    const parsed = parseStrokeFile({ app: "vanbot", version: 1, canvas: { width: 2048, height: 1024, background: "#f4ecd8" }, instructions: [] });
    expect(parsed.log).toBe(true);
    expect(parsed.background).toBe("#f4ecd8");
    expect(parsed.canvas).toEqual({ width: 2048, height: 1024 });
  });

  it("drops an invalid background or canvas size but is still a log", () => {
    const parsed = parseStrokeFile({ canvas: { width: "big", height: 0, background: "red" }, instructions: [] });
    expect(parsed.log).toBe(true);
    expect(parsed.background).toBeUndefined();
    expect(parsed.canvas).toBeUndefined();
  });

  it("treats a log without a canvas as a log", () => {
    expect(parseStrokeFile({ instructions: [] }).log).toBe(true);
  });

  it("plain stroke lists are not logs", () => {
    expect(parseStrokeFile([]).log).toBe(false);
    expect(parseStrokeFile({ strokes: [] }).log).toBe(false);
  });
});

describe("scaleStrokes", () => {
  const stroke: SanitizedStroke = {
    shape: "round",
    color: "#000000",
    opacity: 1,
    width: 40,
    widthEnd: 20,
    aspect: 1,
    angle: 0,
    hardness: 1,
    start: [100, 200],
    segments: [{ c1: [300, 200], c2: [400, 600], end: [1000, 1800] }, { end: [2000, 2000] }],
    medium: "digital",
    load: 1,
    texture: 0,
  };

  it("scales points per axis and widths by the mean factor", () => {
    const [s] = scaleStrokes([stroke], 0.5, 0.5);
    expect(s.start).toEqual([50, 100]);
    expect(s.segments[0]).toEqual({ c1: [150, 100], c2: [200, 300], end: [500, 900] });
    expect(s.segments[1]).toEqual({ end: [1000, 1000] });
    expect(s.width).toBe(20);
    expect(s.widthEnd).toBe(10);
  });

  it("leaves the input untouched", () => {
    scaleStrokes([stroke], 0.5, 0.25);
    expect(stroke.start).toEqual([100, 200]);
    expect(stroke.width).toBe(40);
  });
});
