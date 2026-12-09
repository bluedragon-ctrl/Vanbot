import { createCanvas } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { createBrushRenderer, fillBackground } from "./brush.js";
import type { CanvasFactory } from "./canvas-types.js";
import { finishPainting, finishPixels } from "./finish.js";
import { sanitizeStrokes } from "./sanitize.js";
import type { SanitizedStroke } from "./schema.js";

const factory = ((w: number, h: number) => createCanvas(w, h)) as unknown as CanvasFactory;
const S = 160;

function strokes(raw: object[]): SanitizedStroke[] {
  return sanitizeStrokes(raw, { canvasWidth: S, canvasHeight: S }).strokes;
}

const oil = { color: "#a03020", width: 30, start: [20, 80], segments: [{ c1: [60, 40], c2: [100, 120], end: [140, 80] }], medium: "oil", texture: 0.6, load: 0.8 };

function setup() {
  const c = createCanvas(S, S);
  const ctx = c.getContext("2d") as never as Parameters<typeof fillBackground>[0];
  fillBackground(ctx, "#ffffff");
  const r = createBrushRenderer(factory);
  return { ctx, r };
}

const sum = (a: Float32Array) => a.reduce((x, y) => x + y, 0);

describe("paint surface", () => {
  it("grows with a finished oil stroke and not with animation frames", () => {
    const { ctx, r } = setup();
    const [s] = strokes([oil]);
    r.renderStroke(ctx, s, 0.3);
    r.renderStroke(ctx, s, 0.7);
    expect(sum(r.surface(ctx).data)).toBe(0);
    r.renderStroke(ctx, s);
    const once = sum(r.surface(ctx).data);
    expect(once).toBeGreaterThan(50);
  });

  it("gets nothing from a watercolor glaze, and flat paint or the eraser flattens it", () => {
    const { ctx, r } = setup();
    const [wc] = strokes([{ ...oil, medium: "watercolor" }]);
    r.renderStroke(ctx, wc);
    expect(sum(r.surface(ctx).data)).toBe(0);
    const [s] = strokes([oil]);
    r.renderStroke(ctx, s);
    const before = sum(r.surface(ctx).data);
    const [erase] = strokes([{ ...oil, erase: true, width: 60, hardness: 1 }]);
    r.renderStroke(ctx, erase);
    expect(sum(r.surface(ctx).data)).toBeLessThan(before * 0.2);
  });

  it("is replaced by setSurface (clear and undo)", () => {
    const { ctx, r } = setup();
    const [s] = strokes([oil]);
    r.renderStroke(ctx, s);
    const kept = { ...r.surface(ctx), data: r.surface(ctx).data.slice() };
    r.setSurface(ctx, null);
    expect(sum(r.surface(ctx).data)).toBe(0);
    r.setSurface(ctx, kept);
    expect(sum(r.surface(ctx).data)).toBeCloseTo(sum(kept.data), 3);
  });
});

describe("finishing pass", () => {
  it("leaves the source alone, keeps alpha and is deterministic", () => {
    const { ctx, r } = setup();
    for (const s of strokes([oil])) r.renderStroke(ctx, s);
    const src = ctx.getImageData(0, 0, S, S).data.slice();
    const outA = createCanvas(S, S).getContext("2d") as never as Parameters<typeof fillBackground>[0];
    const outB = createCanvas(S, S).getContext("2d") as never as Parameters<typeof fillBackground>[0];
    finishPainting(ctx, outA, r.surface(ctx), { medium: "oil" });
    finishPainting(ctx, outB, r.surface(ctx), { medium: "oil" });
    expect(ctx.getImageData(0, 0, S, S).data).toEqual(src);
    const a = outA.getImageData(0, 0, S, S).data;
    expect(a).toEqual(outB.getImageData(0, 0, S, S).data);
    expect(a).not.toEqual(src);
    for (let i = 3; i < a.length; i += 4) expect(a[i]).toBe(src[i]);
  });

  it("changes nothing without a ground and without a surface", () => {
    const src = new Uint8ClampedArray(S * S * 4).fill(200);
    const out = new Uint8ClampedArray(src.length);
    finishPixels(src, out, S, S, null, { medium: "digital", ground: "none" });
    expect(out).toEqual(src);
  });

  it("shows the ground on bare canvas and paper", () => {
    const src = new Uint8ClampedArray(S * S * 4).fill(230);
    for (const opts of [{ medium: "oil" as const }, { medium: "watercolor" as const, paper: "cold" as const }]) {
      const out = new Uint8ClampedArray(src.length);
      finishPixels(src, out, S, S, null, opts);
      let diff = 0;
      for (let i = 0; i < out.length; i += 4) diff += Math.abs(out[i] - src[i]);
      expect(diff / (S * S)).toBeGreaterThan(1);
    }
  });
});
