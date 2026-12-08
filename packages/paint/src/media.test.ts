import { createHash } from "node:crypto";
import { createCanvas } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { createBrushRenderer, fillBackground } from "./brush.js";
import type { CanvasFactory } from "./canvas-types.js";
import { sanitizeStrokes } from "./sanitize.js";
import { MEDIUM_PARAMS } from "./media.js";
import { DIGITAL_FIXTURE_STROKES } from "./__fixtures__/digital-strokes.js";

const factory = ((w: number, h: number) => createCanvas(w, h)) as unknown as CanvasFactory;

function renderHash(raw: unknown[], size = 200): string {
  const c = createCanvas(size, size);
  const ctx = c.getContext("2d");
  fillBackground(ctx as never, "#ffffff");
  const r = createBrushRenderer(factory);
  for (const s of sanitizeStrokes(raw, { canvasWidth: size, canvasHeight: size }).strokes) r.renderStroke(ctx as never, s);
  return createHash("sha256").update(ctx.getImageData(0, 0, size, size).data).digest("hex");
}

describe("digital medium", () => {
  it("renders exactly like the engine before media effects", () => {
    expect(DIGITAL_FIXTURE_STROKES.map((raw) => renderHash(raw))).toMatchInlineSnapshot(`
      [
        "1a1bfe5d8393f73416e250490195733e126c26faac05208ebce3e1da74be7707",
        "4ad9ee7c1e7e6621f4151cf7ae6d965e2b45cad5d18bd155d7d36d21dceb6fbc",
        "b0db66db628317a21114d94b812fb7bc608e28231e1807c39d7a91d8ebec50cb",
        "43ed59f8257509736205c7abde9f67cfd991426a7c2162e1b9058a6d602db82b",
      ]
    `);
  });
});

const MEDIA_UNDER_TEST = ["oil", "dry", "watercolor", "ink", "pastel", "charcoal", "pencil"] as const;
const curve = {
  color: "#a03020",
  color2: "#e0c040",
  width: 30,
  widthEnd: 12,
  start: [20, 40],
  segments: [{ c1: [80, 0], c2: [120, 180], end: [185, 150] }],
};

function renderPixels(raw: object, progress = 1, renderer = createBrushRenderer(factory)) {
  const c = createCanvas(200, 200);
  const ctx = c.getContext("2d");
  fillBackground(ctx as never, "#ffffff");
  const s = sanitizeStrokes([raw], { canvasWidth: 200, canvasHeight: 200 }).strokes[0];
  renderer.renderStroke(ctx as never, s, progress);
  return ctx.getImageData(0, 0, 200, 200).data;
}

describe("paint media", () => {
  it.each(MEDIA_UNDER_TEST)("%s is deterministic (fresh renderers, cached renderer)", (medium) => {
    const a = renderPixels({ ...curve, medium });
    const r = createBrushRenderer(factory);
    const b = renderPixels({ ...curve, medium }, 1, r);
    const c = renderPixels({ ...curve, medium }, 1, r); // from the per-stroke caches
    expect(Buffer.compare(Buffer.from(a), Buffer.from(b))).toBe(0);
    expect(Buffer.compare(Buffer.from(b), Buffer.from(c))).toBe(0);
  });

  it.each(MEDIA_UNDER_TEST)("%s differs from digital and depends on the seed", (medium) => {
    const digital = Buffer.from(renderPixels(curve));
    const textured = Buffer.from(renderPixels({ ...curve, medium }));
    const reseeded = Buffer.from(renderPixels({ ...curve, medium, seed: 7 }));
    expect(Buffer.compare(digital, textured)).not.toBe(0);
    expect(Buffer.compare(textured, reseeded)).not.toBe(0);
  });

  it.each(MEDIA_UNDER_TEST)("%s: a partial stroke is a prefix of the full stroke", (medium) => {
    const full = renderPixels({ ...curve, medium });
    const half = renderPixels({ ...curve, medium }, 0.5);
    expect(Buffer.compare(Buffer.from(renderPixels({ ...curve, medium }, 1)), Buffer.from(full))).toBe(0);
    // Pixels painted at half progress: they must (almost always) match the
    // full stroke there, away from the moving front of the stroke.
    let painted = 0;
    let differ = 0;
    for (let y = 0; y < 200; y++) {
      for (let x = 0; x < 100; x++) {
        // Left part of the path only (the stroke moves left to right).
        const i = (y * 200 + x) * 4;
        if (half[i] === 255 && half[i + 1] === 255 && half[i + 2] === 255) continue;
        painted++;
        if (Math.abs(half[i] - full[i]) > 24 || Math.abs(half[i + 1] - full[i + 1]) > 24) differ++;
      }
    }
    expect(painted).toBeGreaterThan(500);
    expect(differ / painted).toBeLessThan(0.1);
  });

  it("an opaque fully loaded stroke still covers what is beneath", () => {
    for (const medium of ["oil", "ink"] as const) {
      const c = createCanvas(200, 200);
      const ctx = c.getContext("2d");
      fillBackground(ctx as never, "#ffffff");
      const s = sanitizeStrokes([{ color: "#111111", width: 40, load: 1, medium, start: [10, 100], segments: [{ end: [190, 100] }] }], {
        canvasWidth: 200,
        canvasHeight: 200,
      }).strokes[0];
      createBrushRenderer(factory).renderStroke(ctx as never, s);
      const d = ctx.getImageData(40, 95, 120, 10).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += d[i];
      // #111111 = 17; white paper would be 255.
      expect(sum / (d.length / 4)).toBeLessThan(45);
    }
  });
  it("bristly strokes start and end raggedly: rows stop at different lengths", () => {
    const px = renderPixels({ color: "#111111", width: 40, shape: "square", hardness: 1, medium: "oil", start: [30, 100], segments: [{ end: [150, 100] }] });
    const starts: number[] = [];
    const ends: number[] = [];
    for (let y = 92; y <= 108; y++) {
      let first = -1;
      let last = -1;
      for (let x = 0; x < 200; x++) {
        if (px[(y * 200 + x) * 4] >= 128) continue;
        if (first < 0) first = x;
        last = x;
      }
      starts.push(first);
      ends.push(last);
    }
    // A clean square tip ends (and starts) almost every row on the same pixel.
    const modeShare = (v: number[]) => Math.max(...v.map((a) => v.filter((b) => b === a).length)) / v.length;
    expect(modeShare(ends)).toBeLessThan(0.5);
    expect(modeShare(starts)).toBeLessThan(0.5);
  });

  it("a stroke running past the canvas edge does not lift off or split inside the canvas", () => {
    // Base layers start and end beyond the edges; their ends must stay as
    // solid as their middle (no pale flecks at the edge).
    const c = createCanvas(200, 200);
    const ctx = c.getContext("2d");
    fillBackground(ctx as never, "#ffffff");
    const s = sanitizeStrokes(
      [{ color: "#111111", width: 60, load: 1, medium: "oil", texture: 1, start: [-10, 100], segments: [{ end: [210, 100] }] }],
      { canvasWidth: 200, canvasHeight: 200 },
    ).strokes[0];
    createBrushRenderer(factory).renderStroke(ctx as never, s);
    const mean = (x: number) => {
      const d = ctx.getImageData(x, 80, 12, 40).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += d[i];
      return sum / (d.length / 4);
    };
    const middle = mean(94);
    expect(mean(0)).toBeLessThan(middle + 12);
    expect(mean(188)).toBeLessThan(middle + 12);
  });
});

/** Mean of channel `ch` over a rectangle of a canvas painted with `raw` strokes (white paper). */
function meanAfter(raw: object[], rect: [number, number, number, number], ch = 0, size = 200): number {
  const c = createCanvas(size, size);
  const ctx = c.getContext("2d");
  fillBackground(ctx as never, "#ffffff");
  const r = createBrushRenderer(factory);
  for (const s of sanitizeStrokes(raw, { canvasWidth: size, canvasHeight: size }).strokes) r.renderStroke(ctx as never, s);
  const d = ctx.getImageData(...rect).data;
  let sum = 0;
  for (let i = ch; i < d.length; i += 4) sum += d[i];
  return sum / (d.length / 4);
}

describe("watercolor", () => {
  const wash = (color: string, y: number, extra: object = {}) => ({
    medium: "watercolor",
    color,
    opacity: 0.6,
    width: 50,
    hardness: 0.8,
    start: [20, y],
    segments: [{ end: [180, y] }],
    ...extra,
  });

  it("glazes: an overlap is darker than either wash, and light paint does not cover dark", () => {
    const blue = meanAfter([wash("#4060c0", 100)], [70, 90, 60, 20], 0);
    const twice = meanAfter([wash("#4060c0", 100), wash("#4060c0", 100, { seed: 1 })], [70, 90, 60, 20], 0);
    expect(twice).toBeLessThan(blue - 20);
    // Yellow over blue: the red channel stays dark (multiply never lightens).
    const yellowOver = meanAfter([wash("#4060c0", 100), wash("#f0e060", 100, { opacity: 1 })], [70, 90, 60, 20], 0);
    expect(yellowOver).toBeLessThan(blue + 3);
    // Near-white paint still covers a good part, like Chinese white.
    const whiteOver = meanAfter([wash("#4060c0", 100), wash("#ffffff", 100, { opacity: 1 })], [70, 90, 60, 20], 0);
    expect(whiteOver).toBeGreaterThan(blue + 0.5 * (255 - blue));
  });

  it("pigment collects at the edge: the rim is darker than the middle of the wash", () => {
    const s = [wash("#4060c0", 100, { width: 80, hardness: 1, opacity: 1 })];
    // Rows just inside the upper edge (60..66, ±spread) vs the middle rows.
    const rim = meanAfter(s, [60, 63, 80, 4], 0);
    const middle = meanAfter(s, [60, 95, 80, 10], 0);
    expect(rim).toBeLessThan(middle - 8);
  });
});

describe("dry drawing media", () => {
  /** Share of near-white pixels (paper showing) in a rectangle. */
  function paperShare(raw: object[], rect: [number, number, number, number]): number {
    const c = createCanvas(200, 200);
    const ctx = c.getContext("2d");
    fillBackground(ctx as never, "#ffffff");
    const r = createBrushRenderer(factory);
    for (const s of sanitizeStrokes(raw, { canvasWidth: 200, canvasHeight: 200 }).strokes) r.renderStroke(ctx as never, s);
    const d = ctx.getImageData(...rect).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 225) n++;
    return n / (d.length / 4);
  }
  const bar = (medium: string, opacity: number, extra: object = {}) => ({
    medium,
    color: "#151515",
    opacity,
    width: 60,
    hardness: 0.9,
    start: [10, 100],
    segments: [{ end: [190, 100] }],
    ...extra,
  });

  it.each(["charcoal", "pencil"])("%s: light pressure lets more paper tooth show than firm pressure", (m) => {
    const firm = paperShare([bar(m, 1)], [50, 85, 100, 30]);
    const light = paperShare([bar(m, 0.35)], [50, 85, 100, 30]);
    expect(firm).toBeLessThan(0.15);
    expect(light).toBeGreaterThan(firm + 0.05);
  });

  it("a soft, wide charcoal stroke (a smudge) shows less tooth than a firm mark of the same tone", () => {
    const mark = paperShare([bar("charcoal", 0.35)], [50, 90, 100, 20]);
    const smudge = paperShare([bar("charcoal", 0.35, { width: 140, hardness: 0.1 })], [50, 90, 100, 20]);
    expect(smudge).toBeLessThan(mark);
  });

  it("other media have no dry tooth", () => {
    for (const m of ["digital", "oil", "dry", "watercolor", "ink", "pastel"] as const) expect(MEDIUM_PARAMS[m].dryTooth).toBe(0);
  });
});

describe("paper", () => {
  const dry = { medium: "dry", color: "#c03030", width: 20, load: 0.3, start: [10, 100], segments: [{ end: [190, 100] }] };
  it("is only set on textured strokes and defaults to smooth", () => {
    const res = sanitizeStrokes(
      [
        { color: "#000", width: 5, start: [0, 0] },
        { color: "#000", width: 5, start: [0, 0], medium: "oil" },
        { color: "#000", width: 5, start: [0, 0], medium: "oil", paper: "ROUGH" },
        { color: "#000", width: 5, start: [0, 0], medium: "oil", paper: "smooth" },
      ],
      { canvasWidth: 200, canvasHeight: 200, defaults: { paper: "cold" } },
    );
    expect(res.strokes.map((s) => s.paper)).toEqual([undefined, "cold", "rough", undefined]);
  });

  it("a rough paper breaks up a dry brush more than smooth paper", () => {
    const covered = (paper?: string) => {
      const d = renderPixels(paper ? { ...dry, paper } : dry);
      let n = 0;
      // Paint left in the dry second half of the stroke (green channel: 48 = paint, 255 = paper).
      for (let y = 85; y < 115; y++) for (let x = 100; x < 190; x++) n += 255 - d[(y * 200 + x) * 4 + 1];
      return n;
    };
    expect(covered("rough")).toBeLessThan(0.92 * covered());
  });
});

describe("sanitizing media fields", () => {
  const o = { canvasWidth: 200, canvasHeight: 200 };
  it("fills preset defaults and clamps", () => {
    const s = sanitizeStrokes([{ color: "#000", width: 5, start: [0, 0], medium: "Oil", load: 3, texture: -1, color2: "#ABC" }], o).strokes[0];
    expect(s.medium).toBe("oil");
    expect(s.load).toBe(1);
    expect(s.texture).toBe(0);
    expect(s.color2).toBe("#aabbcc");
    const ink = sanitizeStrokes([{ color: "#000", width: 5, start: [0, 0], medium: "ink" }], o).strokes[0];
    expect(ink.load).toBe(MEDIUM_PARAMS.ink.load);
  });

  it("uses given defaults, and unknown media fall back instead of dropping the stroke", () => {
    const res = sanitizeStrokes(
      [
        { color: "#000", width: 5, start: [0, 0] },
        { color: "#000", width: 5, start: [0, 0], medium: "acrylic" },
        { color: "#000", width: 5, start: [0, 0], medium: "ink", texture: 0.9 },
      ],
      { ...o, defaults: { medium: "watercolor", texture: 0.2 } },
    );
    expect(res.strokes.map((s) => [s.medium, s.texture])).toEqual([
      ["watercolor", 0.2],
      ["watercolor", 0.2],
      ["ink", 0.9],
    ]);
  });
});

describe("wet-in-wet", () => {
  const wash = { medium: "watercolor", color: "#80a8d8", opacity: 0.7, width: 90, hardness: 0.6, start: [20, 60], segments: [{ end: [180, 60] }] };
  // Starts inside the wash and runs out onto dry paper below it.
  const drop = { medium: "watercolor", color: "#a03050", opacity: 0.8, width: 20, start: [60, 50], segments: [{ end: [140, 180] }] };

  function paint(strokes: object[], dryBefore: number[] = []) {
    const c = createCanvas(200, 200);
    const ctx = c.getContext("2d");
    fillBackground(ctx as never, "#ffffff");
    const r = createBrushRenderer(factory);
    sanitizeStrokes(strokes, { canvasWidth: 200, canvasHeight: 200 }).strokes.forEach((s, i) => {
      if (dryBefore.includes(i)) r.dry();
      r.renderStroke(ctx as never, s);
    });
    return ctx.getImageData(0, 0, 200, 200).data;
  }
  /** Pixels that differ noticeably between two renders, inside a box. */
  function changed(a: Uint8ClampedArray, b: Uint8ClampedArray, x0: number, y0: number, x1: number, y1: number) {
    let n = 0;
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const i = (y * 200 + x) * 4;
        if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 12) n++;
      }
    return n;
  }

  it("is only kept for watercolor and ink", () => {
    const opts = { canvasWidth: 200, canvasHeight: 200 };
    const out = sanitizeStrokes(
      ["watercolor", "ink", "oil", "digital"].map((medium) => ({ ...drop, medium, wet: true })),
      opts,
    ).strokes.map((s) => s.wet);
    expect(out).toEqual([true, true, undefined, undefined]);
  });

  it("bleeds into a wash of the same step, but not onto dry paper", () => {
    const dryDrop = paint([wash, drop]);
    const wetDrop = paint([wash, { ...drop, wet: true }]);
    // Inside the wash (rows 20..100) the wet stroke spreads and softens.
    expect(changed(dryDrop, wetDrop, 0, 15, 200, 100)).toBeGreaterThan(300);
    // Well below the wash the paper was dry: identical pixels.
    expect(changed(dryDrop, wetDrop, 0, 140, 200, 200)).toBe(0);
  });

  it("does nothing once the paint has dried (a later step)", () => {
    const dryDrop = paint([wash, drop]);
    const nextStep = paint([wash, { ...drop, wet: true }], [1]);
    expect(Buffer.compare(Buffer.from(dryDrop), Buffer.from(nextStep))).toBe(0);
  });

  it("keeps the wet paper of each canvas apart", () => {
    const [w, d] = sanitizeStrokes([wash, { ...drop, wet: true }], { canvasWidth: 200, canvasHeight: 200 }).strokes;
    const r = createBrushRenderer(factory);
    const a = createCanvas(200, 200).getContext("2d");
    const b = createCanvas(200, 200).getContext("2d");
    fillBackground(a as never, "#ffffff");
    fillBackground(b as never, "#ffffff");
    r.renderStroke(a as never, w); // wets canvas a only
    r.renderStroke(b as never, d); // canvas b is dry: no bleed
    const alone = paint([{ ...drop, wet: true }]);
    expect(Buffer.compare(Buffer.from(b.getImageData(0, 0, 200, 200).data), Buffer.from(alone))).toBe(0);
    // ...while on canvas a the same stroke still bleeds into the wash.
    r.renderStroke(a as never, d);
    expect(Buffer.compare(Buffer.from(a.getImageData(0, 0, 200, 200).data), Buffer.from(paint([wash, { ...drop, wet: true }])))).toBe(0);
  });

  it("dries every canvas on dry()", () => {
    const [w, d] = sanitizeStrokes([wash, { ...drop, wet: true }], { canvasWidth: 200, canvasHeight: 200 }).strokes;
    const r = createBrushRenderer(factory);
    const a = createCanvas(200, 200).getContext("2d");
    const b = createCanvas(200, 200).getContext("2d");
    for (const ctx of [a, b]) {
      fillBackground(ctx as never, "#ffffff");
      r.renderStroke(ctx as never, w);
    }
    r.dry();
    for (const ctx of [a, b]) r.renderStroke(ctx as never, d);
    const dried = paint([wash, { ...drop, wet: true }], [1]);
    for (const ctx of [a, b]) expect(Buffer.compare(Buffer.from(ctx.getImageData(0, 0, 200, 200).data), Buffer.from(dried))).toBe(0);
  });

  it("renders a partial wet stroke as a prefix and leaves the paper wet only once complete", () => {
    const c = createCanvas(200, 200);
    const ctx = c.getContext("2d");
    fillBackground(ctx as never, "#ffffff");
    const r = createBrushRenderer(factory);
    const [w, d] = sanitizeStrokes([wash, { ...drop, wet: true }], { canvasWidth: 200, canvasHeight: 200 }).strokes;
    r.renderStroke(ctx as never, w, 0.5); // interrupted: wets nothing
    fillBackground(ctx as never, "#ffffff");
    r.renderStroke(ctx as never, d);
    const alone = paint([{ ...drop, wet: true }]);
    expect(Buffer.compare(Buffer.from(ctx.getImageData(0, 0, 200, 200).data), Buffer.from(alone))).toBe(0);
  });
});

describe("impasto", () => {
  /** Mean brightness of a horizontal band of a horizontal stroke. */
  function band(d: Uint8ClampedArray, y0: number, y1: number) {
    let sum = 0;
    let n = 0;
    for (let y = y0; y < y1; y++)
      for (let x = 70; x < 130; x++) {
        const i = (y * 200 + x) * 4;
        sum += d[i] + d[i + 1] + d[i + 2];
        n++;
      }
    return sum / n / 3;
  }
  const stroke = { color: "#3060b0", width: 40, start: [20, 100], segments: [{ end: [180, 100] }] };

  it("lights the upper edge of thick oil paint and shades the lower edge", () => {
    const oil = renderPixels({ ...stroke, medium: "oil", seed: 3 });
    const flat = renderPixels({ ...stroke, medium: "oil", texture: 0, seed: 3 });
    // The stroke spans y 80..120: its upper edge is lit, its lower edge shaded.
    expect(band(oil, 80, 84) - band(oil, 116, 120)).toBeGreaterThan(15);
    expect(Math.abs(band(flat, 80, 84) - band(flat, 116, 120))).toBeLessThan(5);
  });

  it("is off for watercolor", () => {
    expect(MEDIUM_PARAMS.watercolor.impasto).toBe(0);
    expect(MEDIUM_PARAMS.digital.impasto).toBe(0);
  });
});

describe("big strokes", () => {
  it("a stroke animated frame by frame ends exactly like one painted at once (and wets the paper once)", () => {
    for (const medium of ["oil", "watercolor"] as const) {
      const raw = [
        { medium: "watercolor", color: "#80a8d8", opacity: 0.7, width: 90, start: [20, 60], segments: [{ end: [180, 60] }] },
        { medium, color: "#a03050", opacity: 0.8, width: 160, wet: true, start: [10, 120], segments: [{ c1: [60, 20], c2: [140, 200], end: [190, 110] }] },
      ];
      const [wash, big] = sanitizeStrokes(raw, { canvasWidth: 200, canvasHeight: 200 }).strokes;
      const paintAll = (animate: boolean) => {
        const c = createCanvas(200, 200);
        const ctx = c.getContext("2d");
        fillBackground(ctx as never, "#ffffff");
        const r = createBrushRenderer(factory);
        r.renderStroke(ctx as never, wash);
        if (animate) {
          const before = ctx.getImageData(0, 0, 200, 200);
          for (let t = 0.1; t < 1; t += 0.15) {
            ctx.putImageData(before, 0, 0);
            r.renderStroke(ctx as never, big, t);
          }
          ctx.putImageData(before, 0, 0);
        }
        r.renderStroke(ctx as never, big);
        return Buffer.from(ctx.getImageData(0, 0, 200, 200).data);
      };
      expect(Buffer.compare(paintAll(true), paintAll(false))).toBe(0);
    }
  });

  it("keeps hard edges sharp when stamped at reduced resolution", () => {
    const c = createCanvas(600, 600);
    const ctx = c.getContext("2d");
    fillBackground(ctx as never, "#ffffff");
    const s = sanitizeStrokes([{ shape: "square", color: "#000000", width: 400, start: [100, 300], segments: [{ end: [500, 300] }] }], {
      canvasWidth: 600,
      canvasHeight: 600,
    }).strokes[0];
    createBrushRenderer(factory).renderStroke(ctx as never, s);
    // The top edge (y = 100) along x = 300: at most 2 px between paper and paint.
    const col = ctx.getImageData(300, 90, 1, 20).data;
    let partial = 0;
    for (let i = 0; i < col.length; i += 4) if (col[i] > 10 && col[i] < 245) partial++;
    expect(partial).toBeLessThanOrEqual(2);
  });
});

describe("renderer caches", () => {
  it("shares one round tip mask across angles", () => {
    const r = createBrushRenderer(factory);
    const tip = { shape: "round", aspect: 1, hardness: 0.5 } as const;
    expect(r.getTip({ ...tip, angle: 30 }, 20)).toBe(r.getTip({ ...tip, angle: 0 }, 20));
  });

  it("keeps the animation cache across dry() while nothing is wet", () => {
    let made = 0;
    const counting = ((w: number, h: number) => {
      made++;
      return createCanvas(w, h);
    }) as unknown as CanvasFactory;
    const r = createBrushRenderer(counting);
    const raw = { ...curve, medium: "oil" };
    const s = sanitizeStrokes([raw], { canvasWidth: 200, canvasHeight: 200 }).strokes[0];
    const c = createCanvas(200, 200);
    const ctx = c.getContext("2d");
    fillBackground(ctx as never, "#ffffff");
    r.renderStroke(ctx as never, s, 0.3);
    r.dry();
    const before = made;
    r.renderStroke(ctx as never, s, 0.6);
    r.dry();
    r.renderStroke(ctx as never, s, 0.9);
    // No layer is painted again for the later frames.
    expect(made).toBe(before);
    // The cached final frame matches a fresh render.
    fillBackground(ctx as never, "#ffffff");
    r.renderStroke(ctx as never, s, 1);
    const fresh = renderPixels(raw);
    expect(Buffer.compare(Buffer.from(ctx.getImageData(0, 0, 200, 200).data), Buffer.from(fresh))).toBe(0);
  });
});
