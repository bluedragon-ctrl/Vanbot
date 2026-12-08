import { describe, expect, it } from "vitest";
import { computeStamps, pathLength, stampSpacing } from "./sampling.js";
import { sanitizeStroke, sanitizeStrokes } from "./sanitize.js";
import { MAX_SEGMENTS } from "./schema.js";
import { createBrushRenderer, tipCoverage } from "./brush.js";
import type { CanvasFactory, Context2DLike } from "./canvas-types.js";
import type { SanitizedStroke } from "./schema.js";

const opts = { canvasWidth: 1000, canvasHeight: 800 };

function stroke(partial: Partial<SanitizedStroke>): SanitizedStroke {
  return sanitizeStroke({ color: "#000000", width: 10, start: [0, 0], ...partial }, opts)!;
}

describe("arc-length sampling", () => {
  it("spaces stamps evenly along a strongly curved cubic", () => {
    // Control points bunched at one end make t-spacing very uneven.
    const s = stroke({
      width: 20,
      start: [100, 100],
      segments: [{ c1: [110, 100], c2: [120, 100], end: [800, 600] }, { c1: [850, 650], c2: [700, 900], end: [500, 500] }],
    });
    const stamps = computeStamps(s);
    const expected = stampSpacing(20);
    const gaps: number[] = [];
    for (let i = 1; i < stamps.length - 1; i++) {
      gaps.push(Math.hypot(stamps[i].x - stamps[i - 1].x, stamps[i].y - stamps[i - 1].y));
    }
    for (const g of gaps) {
      // Chord distance is at most the arc distance; on curves it is slightly less.
      expect(g).toBeGreaterThan(expected * 0.9);
      expect(g).toBeLessThan(expected * 1.05);
    }
    const len = pathLength(s);
    expect(stamps.length).toBeGreaterThan(len / expected - 2);
    expect(stamps.length).toBeLessThan(len / expected + 3);
    // Ends exactly at the last point.
    const last = stamps[stamps.length - 1];
    expect(last.x).toBeCloseTo(500, 1);
    expect(last.y).toBeCloseTo(500, 1);
  });

  it("computes the correct length of a straight line", () => {
    expect(pathLength(stroke({ start: [0, 0], segments: [{ end: [300, 400] }] }))).toBeCloseTo(500, 6);
  });

  it("interpolates width and adapts spacing to it", () => {
    const s = stroke({ width: 40, widthEnd: 4, start: [0, 100], segments: [{ end: [600, 100] }] });
    const stamps = computeStamps(s);
    expect(stamps[0].width).toBeCloseTo(40);
    expect(stamps[stamps.length - 1].width).toBeCloseTo(4);
    const firstGap = stamps[1].x - stamps[0].x;
    const lastGap = stamps[stamps.length - 2].x - stamps[stamps.length - 3].x;
    expect(firstGap).toBeCloseTo(stampSpacing(40), 1);
    expect(lastGap).toBeLessThan(1.1);
    expect(lastGap).toBeGreaterThanOrEqual(1);
  });

  it("uses tighter spacing for thin and for very large tips", () => {
    expect(stampSpacing(10)).toBeCloseTo(1.5);
    expect(stampSpacing(100, 0.1)).toBeCloseTo(1.5);
    expect(stampSpacing(700)).toBeLessThan(700 * 0.15);
    expect(stampSpacing(2)).toBe(1);
  });

  it("a dot stroke (no segments) produces exactly one stamp", () => {
    const stamps = computeStamps(stroke({ start: [50, 60], width: 30 }));
    expect(stamps).toEqual([{ x: 50, y: 60, width: 30 }]);
  });

  it("a zero-length path also produces one stamp", () => {
    expect(computeStamps(stroke({ start: [5, 5], segments: [{ end: [5, 5] }] }))).toHaveLength(1);
  });
});

describe("sanitizing", () => {
  it("keeps at most MAX_SEGMENTS segments", () => {
    const segments = Array.from({ length: 300 }, (_, i) => ({ end: [10 + (i % 2) * 5, 10] }));
    const s = sanitizeStroke({ color: "#000", width: 5, start: [10, 10], segments }, opts)!;
    expect(s.segments).toHaveLength(MAX_SEGMENTS);
  });

  it("drops segments past the path length budget (but keeps the first)", () => {
    const zigzag = Array.from({ length: 40 }, (_, i) => ({ end: [i % 2 ? 100 : 900, 400] }));
    const s = sanitizeStroke({ color: "#000", width: 5, start: [100, 400], segments: zigzag }, opts)!;
    // Default budget: 4 × 1000 px = 5 legs of 800 px.
    expect(s.segments).toHaveLength(5);
    expect(pathLength(s)).toBeLessThanOrEqual(4000);
    const one = sanitizeStroke({ color: "#000", width: 5, start: [0, 0], segments: [{ end: [1000, 800] }] }, { ...opts, maxPathLength: 10 })!;
    expect(one.segments).toHaveLength(1);
    // Curves count by their control polygon.
    const curve = sanitizeStroke(
      { color: "#000", width: 5, start: [0, 0], segments: [{ c1: [0, 500], c2: [500, 500], end: [500, 0] }, { end: [0, 0] }] },
      { ...opts, maxPathLength: 1600 },
    )!;
    expect(curve.segments).toHaveLength(1);
  });

  it("fills in defaults", () => {
    const s = sanitizeStroke({ color: "#ABC", width: 5, start: [1, 2] }, opts)!;
    expect(s).toEqual({
      shape: "round",
      color: "#aabbcc",
      opacity: 1,
      width: 5,
      widthEnd: 5,
      aspect: 1,
      angle: 0,
      hardness: 1,
      start: [1, 2],
      segments: [],
      medium: "digital",
      load: 1,
      texture: 0.5,
    });
    expect(sanitizeStroke({ shape: "flat", color: "#000000", width: 5, start: [0, 0] }, opts)!.aspect).toBe(0.25);
    expect(sanitizeStroke({ shape: "ellipse", color: "#000000", width: 5, start: [0, 0] }, opts)!.aspect).toBe(0.5);
  });

  it("clamps out-of-range values", () => {
    const s = sanitizeStroke(
      {
        shape: "ellipse",
        color: "#123456",
        opacity: 3,
        width: 99999,
        widthEnd: -4,
        aspect: 0,
        hardness: -1,
        angle: -90,
        start: [-5000, 5000],
        segments: [{ c1: [2000, 0], end: [500, 400] }],
      },
      opts,
    )!;
    expect(s.opacity).toBe(1);
    expect(s.width).toBe(1000); // max canvas side
    expect(s.widthEnd).toBe(1);
    expect(s.aspect).toBeGreaterThan(0);
    expect(s.hardness).toBe(0);
    expect(s.angle).toBe(270);
    expect(s.start).toEqual([-50, 850]); // 5% margin of the larger side
    // A lone c1 is used for both control points, and clamped.
    expect(s.segments[0]).toEqual({ c1: [1050, 0], c2: [1050, 0], end: [500, 400] });
  });

  it("turns aspect > 1 into a rotated tip", () => {
    const s = sanitizeStroke({ shape: "ellipse", color: "#000000", width: 10, aspect: 4, start: [0, 0] }, opts)!;
    expect(s.aspect).toBe(0.25);
    expect(s.angle).toBe(90);
  });

  it("drops invalid strokes instead of failing the whole list", () => {
    const res = sanitizeStrokes(
      [
        { color: "#000000", width: 5, start: [0, 0] },
        { color: "red", width: 5, start: [0, 0] }, // bad colour
        { color: "#000000", start: [0, 0] }, // missing width
        { color: "#000000", width: 5, start: [0] }, // bad point
        { color: "#000000", width: 5, start: [0, 0], segments: [{ c1: [1, 1] }] }, // segment without end
        { color: "#000000", width: Number.NaN, start: [0, 0] },
        "nonsense",
        null,
        { color: "#ffffff", width: 5, start: [0, 0], shape: "triangle" },
        { color: "#ffffff", width: 5, start: [0, 0], shape: "square", extra: "ignored" },
      ],
      opts,
    );
    expect(res.strokes).toHaveLength(2);
    expect(res.dropped).toBe(8);
    expect(res.strokes[1]).not.toHaveProperty("extra");
  });

  it("truncates to maxStrokes", () => {
    const many = Array.from({ length: 10 }, () => ({ color: "#000000", width: 5, start: [0, 0] }));
    const res = sanitizeStrokes(many, { ...opts, maxStrokes: 4 });
    expect(res.strokes).toHaveLength(4);
    expect(res.truncated).toBe(6);
  });

  it("treats a fractional or negative maxStrokes as a whole count >= 0", () => {
    const many = Array.from({ length: 5 }, () => ({ color: "#000000", width: 5, start: [0, 0] }));
    expect(sanitizeStrokes(many, { ...opts, maxStrokes: 2.5 }).strokes).toHaveLength(2);
    const none = sanitizeStrokes(many, { ...opts, maxStrokes: -1 });
    expect(none.strokes).toHaveLength(0);
    expect(none.truncated).toBe(5);
  });

  it("handles non-array input", () => {
    expect(sanitizeStrokes(undefined, opts).strokes).toEqual([]);
    expect(sanitizeStrokes({}, opts).dropped).toBe(1);
  });

  it("needs a colour unless the stroke erases", () => {
    expect(sanitizeStroke({ width: 5, start: [1, 2] }, opts)).toBeNull();
    expect(sanitizeStroke({ width: 5, start: [1, 2], erase: false }, opts)).toBeNull();
  });

  it("turns an eraser stroke into flat paint in the background colour", () => {
    const raw = {
      erase: true,
      color: "#123456",
      medium: "watercolor",
      wet: true,
      color2: "#ff0000",
      texture: 0.9,
      load: 0.2,
      paper: "rough",
      opacity: 0.5,
      hardness: 0.3,
      width: 40,
      start: [10, 10],
      segments: [{ end: [200, 10] }],
    };
    const s = sanitizeStroke(raw, { ...opts, background: "#FAF0E6", defaults: { medium: "oil", paper: "cold" } })!;
    expect(s).toMatchObject({ erase: true, color: "#faf0e6", medium: "digital", texture: 0, load: 1, opacity: 0.5, hardness: 0.3, width: 40 });
    expect(s.wet).toBeUndefined();
    expect(s.color2).toBeUndefined();
    expect(s.paper).toBeUndefined();
    // Without a background (replaying sanitized strokes) it keeps its colour; no colour at all = white.
    expect(sanitizeStroke(raw, opts)!.color).toBe("#123456");
    expect(sanitizeStroke({ erase: true, width: 5, start: [0, 0] }, opts)!.color).toBe("#ffffff");
    // Sanitizing again gives the same stroke.
    expect(sanitizeStroke(s, opts)).toEqual(s);
  });
});

describe("brush tip", () => {
  it("is fully covered in the middle and empty outside", () => {
    for (const shape of ["round", "square", "flat", "ellipse"] as const) {
      expect(tipCoverage(shape, 0, 0, 20, 10, 1)).toBe(1);
      expect(tipCoverage(shape, 25, 0, 20, 10, 1)).toBe(0);
      expect(tipCoverage(shape, 0, 12, 20, 10, 1)).toBe(0);
    }
  });

  it("has a soft falloff when hardness < 1", () => {
    const hard = tipCoverage("round", 15, 0, 20, 20, 1);
    const soft = tipCoverage("round", 15, 0, 20, 20, 0);
    expect(hard).toBe(1);
    expect(soft).toBeGreaterThan(0);
    expect(soft).toBeLessThan(0.5);
    // Monotonic decrease from centre to edge.
    let prev = 2;
    for (let x = 0; x <= 20; x += 2) {
      const c = tipCoverage("round", x, 0, 20, 20, 0.3);
      expect(c).toBeLessThanOrEqual(prev);
      prev = c;
    }
  });

  it("square corners are covered, round corners are not", () => {
    expect(tipCoverage("square", 9, 9, 10, 10, 1)).toBe(1);
    expect(tipCoverage("round", 9, 9, 10, 10, 1)).toBe(0);
  });
});

/** A fake canvas that records how many stamps are drawn onto stroke layers. */
function fakeCanvas() {
  const layerDraws: number[] = [];
  const makeCtx = (width: number, height: number, onDraw?: () => void): Context2DLike => ({
    canvas: { width, height },
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    fillStyle: "",
    imageSmoothingEnabled: true,
    save() {},
    restore() {},
    clearRect() {},
    fillRect() {},
    drawImage() {
      onDraw?.();
    },
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    getImageData: (_x, _y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData() {},
    setTransform() {},
  });
  const factory: CanvasFactory = (width, height) => {
    const index = layerDraws.push(0) - 1;
    const ctx = makeCtx(width, height, () => layerDraws[index]++);
    return { width, height, getContext: () => ctx };
  };
  return { factory, target: makeCtx(1000, 800), layerDraws };
}

describe("partial stroke rendering", () => {
  const s = stroke({ start: [100, 100], segments: [{ end: [600, 100] }] });

  it("draws only the requested fraction of the stamps", () => {
    const total = computeStamps(s).length;
    const counts = [0.25, 0.5, 1].map((p) => {
      const { factory, target, layerDraws } = fakeCanvas();
      createBrushRenderer(factory).renderStroke(target, s, p);
      return layerDraws[layerDraws.length - 1]; // the stroke layer (the tip is created first)
    });
    expect(counts[0]).toBe(Math.ceil(total * 0.25));
    expect(counts[1]).toBe(Math.ceil(total * 0.5));
    expect(counts[2]).toBe(total);
  });

  it("draws nothing at progress 0", () => {
    const { factory, target, layerDraws } = fakeCanvas();
    createBrushRenderer(factory).renderStroke(target, s, 0);
    expect(layerDraws).toEqual([]);
  });
});
