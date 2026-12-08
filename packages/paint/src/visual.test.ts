/**
 * Visual regression: renders a fixed set of scenes and compares them with the
 * reference PNGs in __fixtures__/visual/.
 *
 * The other tests check properties of the output (coverage, color, bleed);
 * these catch any change to the look itself. A tolerance of one level per
 * channel absorbs rounding differences between machines, so a change that
 * moves pixels by only one level (invisible) passes.
 *
 * After an intended change to the look, regenerate the references with
 *   npm run test:visual:update -w @vanbot/paint
 * and look at the new PNGs before committing them. On a mismatch the actual
 * image and a diff (changed pixels in red) are written to visual-out/.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas, loadImage, type Canvas } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { createBrushRenderer, fillBackground } from "./brush.js";
import type { CanvasFactory, Context2DLike } from "./canvas-types.js";
import { MEDIA, type Medium } from "./media.js";
import type { Paper } from "./paper.js";
import { sanitizeStrokes } from "./sanitize.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REF_DIR = join(HERE, "__fixtures__", "visual");
const OUT_DIR = join(HERE, "..", "visual-out");
const UPDATE = process.env.UPDATE_VISUAL === "1";

/** A channel may differ by this much (off-by-one rounding between machines)
 * without counting as changed. Small parameter tweaks move many pixels by 2. */
const CHANNEL_TOLERANCE = 1;
/** Fraction of pixels allowed to exceed the tolerance. */
const MAX_CHANGED = 0.001;

const factory = ((w: number, h: number) => createCanvas(w, h)) as unknown as CanvasFactory;
const SIZE = 256;
const BG = "#f4f0e8";

/** One of each kind of stroke: a curve, a flat two-color wash, a thin
 * semi-transparent line, a huge soft stroke, a single dab and a wet stroke. */
const SCENE: unknown[] = [
  { color: "#335577", width: 16, start: [20, 30], segments: [{ c1: [75, 10], c2: [150, 70], end: [235, 40] }] },
  { color: "#cc4422", color2: "#ffee88", width: 30, widthEnd: 10, shape: "flat", angle: 30, start: [30, 100], segments: [{ end: [225, 130] }], load: 0.3 },
  { color: "#224411", width: 5, hardness: 0.4, opacity: 0.6, start: [50, 200], segments: [{ c1: [100, 150], c2: [150, 250], end: [210, 190] }, { end: [240, 235] }] },
  { color: "#88aadd", width: 150, hardness: 0.2, start: [-10, 150], segments: [{ end: [270, 165] }] },
  { color: "#ffffff", width: 22, start: [125, 125] },
  { color: "#553311", width: 10, wet: true, start: [-5, 60], segments: [{ c1: [100, 75], c2: [150, 50], end: [265, 80] }] },
];

interface Scene {
  name: string;
  medium: Medium;
  paper: Paper;
  /** Progress of the last stroke, to check a frame in the middle of the animation. */
  lastProgress?: number;
}

const SCENES: Scene[] = [
  ...MEDIA.flatMap((medium): Scene[] =>
    medium === "digital"
      ? [{ name: "digital", medium, paper: "smooth" }]
      : [
          { name: `${medium}-smooth`, medium, paper: "smooth" },
          { name: `${medium}-rough`, medium, paper: "rough" },
        ],
  ),
  { name: "oil-half", medium: "oil", paper: "cold", lastProgress: 0.5 },
  { name: "watercolor-half", medium: "watercolor", paper: "cold", lastProgress: 0.5 },
];

function render(scene: Scene): Canvas {
  const canvas = createCanvas(SIZE, SIZE);
  const ctx = canvas.getContext("2d") as unknown as Context2DLike;
  fillBackground(ctx, BG);
  const { strokes } = sanitizeStrokes(SCENE, {
    canvasWidth: SIZE,
    canvasHeight: SIZE,
    defaults: { medium: scene.medium, paper: scene.paper },
  });
  const r = createBrushRenderer(factory);
  strokes.forEach((s, i) => r.renderStroke(ctx, s, i === strokes.length - 1 ? (scene.lastProgress ?? 1) : 1));
  return canvas;
}

async function pixelsOf(png: Buffer): Promise<Uint8ClampedArray> {
  const img = await loadImage(png);
  const c = createCanvas(img.width, img.height);
  const ctx = c.getContext("2d");
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, img.width, img.height).data;
}

interface Diff {
  changed: number;
  maxDelta: number;
  image: Canvas;
}

function diff(actual: Uint8ClampedArray, expected: Uint8ClampedArray, w: number, h: number): Diff {
  const image = createCanvas(w, h);
  const ctx = image.getContext("2d");
  const out = ctx.createImageData(w, h);
  let changed = 0;
  let maxDelta = 0;
  for (let i = 0; i < actual.length; i += 4) {
    const d = Math.max(
      Math.abs(actual[i]! - expected[i]!),
      Math.abs(actual[i + 1]! - expected[i + 1]!),
      Math.abs(actual[i + 2]! - expected[i + 2]!),
      Math.abs(actual[i + 3]! - expected[i + 3]!),
    );
    maxDelta = Math.max(maxDelta, d);
    // Faded reference underneath, changed pixels in red.
    const grey = 192 + (expected[i]! + expected[i + 1]! + expected[i + 2]!) / 12;
    const hit = d > CHANNEL_TOLERANCE;
    if (hit) changed++;
    out.data[i] = hit ? 255 : grey;
    out.data[i + 1] = hit ? 0 : grey;
    out.data[i + 2] = hit ? 0 : grey;
    out.data[i + 3] = 255;
  }
  ctx.putImageData(out, 0, 0);
  return { changed, maxDelta, image };
}

describe("visual regression", () => {
  for (const scene of SCENES) {
    it(scene.name, async () => {
      const canvas = render(scene);
      const png = canvas.toBuffer("image/png");
      const ref = join(REF_DIR, `${scene.name}.png`);
      if (UPDATE) {
        mkdirSync(REF_DIR, { recursive: true });
        writeFileSync(ref, png);
        return;
      }
      if (!existsSync(ref)) expect.fail(`missing reference ${scene.name}.png; run test:visual:update to create it`);
      const actual = canvas.getContext("2d").getImageData(0, 0, SIZE, SIZE).data;
      const expected = await pixelsOf(readFileSync(ref));
      expect(expected.length).toBe(actual.length);
      const d = diff(actual, expected, SIZE, SIZE);
      if (d.changed > MAX_CHANGED * SIZE * SIZE) {
        mkdirSync(OUT_DIR, { recursive: true });
        writeFileSync(join(OUT_DIR, `${scene.name}.png`), png);
        writeFileSync(join(OUT_DIR, `${scene.name}-diff.png`), d.image.toBuffer("image/png"));
        expect.fail(
          `${scene.name}: ${d.changed} pixels changed (max delta ${d.maxDelta}); ` +
            `see visual-out/${scene.name}.png and ${scene.name}-diff.png`,
        );
      }
    });
  }
});
