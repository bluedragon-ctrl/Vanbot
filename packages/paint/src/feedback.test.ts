import { describe, expect, it } from "vitest";
import { effectStamps } from "./effects/stamps.js";
import { MEDIUM_PARAMS } from "./media.js";
import { sanitizeStroke, sanitizeStrokes } from "./sanitize.js";

const opts = { canvasWidth: 1024, canvasHeight: 1024 };
const bounds = { width: 1024, height: 1024 };

describe("sanitize warnings", () => {
  it("reports unknown fields and tip settings the brush ignores", () => {
    const res = sanitizeStrokes(
      [
        { color: "#000000", width: 100, start: [650, 330], segments: [{ end: [750, 330] }], shape: "square", aspect: 0.1, width_note: 0 },
        { color: "#000000", width: 10, start: [0, 0] },
      ],
      opts,
    );
    expect(res.strokes).toHaveLength(2);
    expect(res.warnings).toEqual([
      'stroke 1: unknown field "width_note" ignored',
      "stroke 1: aspect ignored: only flat and ellipse tips use it",
    ]);
  });

  it("reports clamped values, ignored wet and dropped strokes", () => {
    const res = sanitizeStrokes(
      [
        { color: "#ffffff", width: 5, start: [10, 10], opacity: 1.5, wet: true, medium: "oil" },
        { width: 5, start: [10, 10] },
        { color: "red", width: 5, start: [10, 10] },
      ],
      opts,
    );
    expect(res.dropped).toBe(2);
    expect(res.warnings[0]).toBe("stroke 1: opacity 1.5 clamped to 1");
    expect(res.warnings[1]).toMatch(/^stroke 1: wet ignored/);
    expect(res.warnings[2]).toMatch(/^stroke 2: no color/);
    expect(res.warnings[3]).toMatch(/^stroke 3: invalid color/);
  });

  it("reports an unknown paper and the paper used instead", () => {
    const stroke = { color: "#000000", width: 10, start: [10, 10], medium: "oil", paper: "Linen" };
    const notes: string[] = [];
    expect(sanitizeStroke(stroke, { ...opts, defaults: { paper: "rough" } }, (m) => notes.push(m))?.paper).toBe("rough");
    expect(sanitizeStroke(stroke, opts, (m) => notes.push(m))?.paper).toBeUndefined();
    expect(notes).toEqual(['unknown paper "Linen": painted on rough', 'unknown paper "Linen": painted on smooth']);
  });

  it("says nothing about clean strokes", () => {
    const warn: string[] = [];
    sanitizeStroke({ color: "#123456", width: 40, start: [100, 100], segments: [{ end: [400, 120] }], shape: "flat", aspect: 0.2, angle: 30 }, opts, (m) =>
      warn.push(m),
    );
    expect(warn).toEqual([]);
  });
});

describe("lift-off at the canvas edge", () => {
  const band = (endX: number) =>
    sanitizeStroke(
      { color: "#202050", width: 240, start: [300, 70], segments: [{ end: [endX, 70] }], shape: "square", medium: "oil", load: 1 },
      opts,
    )!;
  // Without bounds every end lifts off inside the canvas.
  const lastStamp = (s: ReturnType<typeof band>, b?: typeof bounds) => {
    const st = effectStamps(s, MEDIUM_PARAMS.oil, 1, b);
    return st[st.length - 1];
  };

  it("a band whose tip reaches the edge does not narrow or fray there", () => {
    // End point 904 + half the 240 px tip = 1024: the brush lifts off the canvas.
    const s = band(904);
    const edge = lastStamp(s, bounds);
    const inside = lastStamp(s);
    expect(edge.width).toBeGreaterThan(inside.width + 20);
    expect(edge.width).toBeGreaterThan(225);
    expect(edge.level).toBeLessThanOrEqual(inside.level);
    expect(edge.ragged ?? 0).toBe(0);
  });

  it("a band that stops well inside the canvas still lifts off", () => {
    const s = band(600);
    expect(lastStamp(s, bounds)).toEqual(lastStamp(s));
  });

  it("a flat tip moving along its thin side needs to reach the edge itself", () => {
    // Upright flat tip (200 tall, 20 wide) moving right: it reaches only 10 px ahead of its centre.
    const s = sanitizeStroke(
      { color: "#202050", width: 200, start: [400, 500], segments: [{ end: [1000, 500] }], shape: "flat", aspect: 0.1, angle: 90, medium: "oil" },
      opts,
    )!;
    expect(lastStamp(s, bounds)).toEqual(lastStamp(s));
    const t = sanitizeStroke(
      { color: "#202050", width: 200, start: [400, 500], segments: [{ end: [1016, 500] }], shape: "flat", aspect: 0.1, angle: 90, medium: "oil" },
      opts,
    )!;
    expect(lastStamp(t, bounds)).not.toEqual(lastStamp(t));
  });
});
