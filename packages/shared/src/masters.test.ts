import { describe, expect, it } from "vitest";
import { MEDIA, PAPERS, sanitizeStroke } from "@vanbot/paint";
import { countMasterStroke, expandMasterStroke, findMaster, MASTERS } from "./masters.js";
import { STYLES } from "./styles.js";

const botc = findMaster("botc")!;
const expand = (raw: unknown, counts = new Map<string, number>()) => {
  const notes: string[] = [];
  const strokes = expandMasterStroke(botc, raw, (m) => notes.push(m), counts);
  if (strokes.length) countMasterStroke(botc, raw, counts); // as if painted
  return { strokes, notes };
};

describe("masters", () => {
  it("have unique ids that differ from the artists'", () => {
    const ids = [...MASTERS.map((m) => m.id), ...STYLES.map((s) => s.id)];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(MASTERS.map((m) => [m.id, m] as const))("%s: a consistent setup", (_, m) => {
    expect(MEDIA).toContain(m.medium);
    expect(PAPERS).toContain(m.paper);
    expect(m.background).toMatch(/^#[0-9a-f]{6}$/);
    expect(m.phases.length).toBeGreaterThan(0);
    expect(m.minSteps).toBeLessThanOrEqual(m.phases.length);
    expect(new Set(m.brushes.map((b) => b.id)).size).toBe(m.brushes.length);
    expect(new Set(m.tones.map((t) => t.id)).size).toBe(m.tones.length);
    for (const b of m.brushes) {
      expect(b.width[0]).toBeLessThanOrEqual(b.width[1]);
      if (b.medium) expect(MEDIA).toContain(b.medium);
      for (const t of b.tones ?? []) expect(m.tones.map((x) => x.id)).toContain(t);
    }
    for (const t of m.tones) expect(t.color).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe("expandMasterStroke (Bot'c)", () => {
  it("sets shape, colour, opacity and medium from the brush and the tone", () => {
    const { strokes, notes } = expand({ brush: "goat", tone: "dan", width: 80, start: [100, 100], segments: [{ end: [300, 120] }] });
    expect(notes).toEqual([]);
    expect(strokes).toHaveLength(1);
    expect(strokes[0]).toMatchObject({ shape: "round", color: "#262626", opacity: 0.4, medium: "watercolor", width: 80 });
  });

  it("clamps the width to the brush's range", () => {
    const { strokes, notes } = expand({ brush: "vein", tone: "jiao", width: 30, start: [10, 10] });
    expect(strokes[0].width).toBe(6);
    expect(notes[0]).toMatch(/clamped to 6/);
  });

  it("drops unknown brushes and tones with a note", () => {
    expect(expand({ brush: "fan", tone: "nong", width: 10, start: [0, 0] }).strokes).toEqual([]);
    const r = expand({ brush: "wolf", tone: "#ff0000", width: 10, start: [0, 0] });
    expect(r.strokes).toEqual([]);
    expect(r.notes[0]).toMatch(/unknown tone/);
  });

  it("ignores fields the brush and the tone set", () => {
    const { strokes, notes } = expand({ brush: "wolf", tone: "nong", color: "#00ff00", hardness: 0.1, width: 10, start: [0, 0] });
    expect(strokes[0].color).toBe("#141414");
    expect(notes[0]).toMatch(/"color", "hardness" ignored/);
  });

  it("only turns brushes that may turn, and dries brushes that may go dry", () => {
    expect(expand({ brush: "side", tone: "zhong", width: 40, angle: 30, start: [0, 0] }).strokes[0].angle).toBe(30);
    const wolf = expand({ brush: "wolf", tone: "zhong", width: 10, angle: 30, dry: true, start: [0, 0] });
    expect(wolf.strokes[0].angle).toBeUndefined();
    expect(wolf.strokes[0].load).toBe(0.15);
  });

  it("stamps a cinnabar seal with carved lines, once per call", () => {
    const counts = new Map<string, number>();
    const first = expand({ brush: "seal", tone: "jiao", width: 40, start: [900, 900], segments: [{ end: [950, 950] }] }, counts);
    expect(first.strokes.length).toBeGreaterThan(3);
    expect(first.strokes[0]).toMatchObject({ shape: "square", color: "#b8281e" });
    expect(first.strokes[0].segments).toBeUndefined();
    expect(first.strokes.slice(1).every((s) => s.color === botc.background)).toBe(true);
    expect(first.notes.join(" ")).toMatch(/only takes cinnabar/);
    // The same seal at the same place every time.
    expect(expand({ brush: "seal", tone: "cinnabar", width: 40, start: [900, 900] }).strokes).toEqual(first.strokes);
    expect(expand({ brush: "seal", tone: "cinnabar", width: 40, start: [100, 900] }, counts).strokes).toEqual([]);
  });

  it("only a painted stroke uses up its brush's per-call allowance", () => {
    const counts = new Map<string, number>();
    const seal = { brush: "seal", tone: "cinnabar", width: 40, start: [900, 900] };
    // Expanded but not painted (e.g. dropped by sanitizing or the stroke limit): not counted.
    expect(expandMasterStroke(botc, seal, () => {}, counts).length).toBeGreaterThan(0);
    expect(counts.get("seal")).toBeUndefined();
    expect(expandMasterStroke(botc, seal, () => {}, counts).length).toBeGreaterThan(0);
    countMasterStroke(botc, seal, counts);
    expect(counts.get("seal")).toBe(1);
    expect(expandMasterStroke(botc, seal, () => {}, counts)).toEqual([]);
    // Unknown brushes are not counted.
    countMasterStroke(botc, { brush: "nope" }, counts);
    expect(counts.has("nope")).toBe(false);
  });

  it("gives strokes that survive sanitizing", () => {
    const raw = [
      { brush: "wolf", tone: "nong", width: 30, widthEnd: 8, start: [40, 980], segments: [{ c1: [120, 880], c2: [160, 820], end: [230, 760] }], dry: true },
      { brush: "goat", tone: "indigo", width: 150, start: [700, 800], segments: [{ end: [1000, 790] }] },
      { brush: "wolf", tone: "nong", width: 10, wet: true, start: [720, 800], segments: [{ end: [800, 790] }] },
      { brush: "seal", tone: "cinnabar", width: 44, start: [880, 940] },
    ];
    const counts = new Map<string, number>();
    const notes: string[] = [];
    for (const r of raw) {
      const strokes = expandMasterStroke(botc, r, (m) => notes.push(m), counts);
      countMasterStroke(botc, r, counts);
      for (const s of strokes) {
        expect(sanitizeStroke(s, { canvasWidth: 1024, canvasHeight: 1024, defaults: { medium: botc.medium, paper: botc.paper } }, (m) => notes.push(m))).not.toBeNull();
      }
    }
    expect(notes).toEqual([]);
  });
});

describe("expandMasterStroke (E.H.)", () => {
  const eh = findMaster("eh")!;
  const run = (raw: unknown) => {
    const notes: string[] = [];
    return { strokes: expandMasterStroke(eh, raw, (m) => notes.push(m)), notes };
  };

  it("draws in pencil with graphite tones", () => {
    const { strokes, notes } = run({ brush: "hb", tone: "dark", width: 3, widthEnd: 2, start: [100, 100], segments: [{ end: [300, 120] }] });
    expect(notes).toEqual([]);
    expect(strokes[0]).toMatchObject({ medium: "pencil", shape: "round", color: "#26262b", opacity: 0.82, width: 3, widthEnd: 2 });
  });

  it("keeps each pencil to its own pressures", () => {
    const { strokes, notes } = run({ brush: "hard", tone: "black", width: 2, start: [0, 0] });
    expect(strokes[0].color).toBe(eh.tones.find((t) => t.id === "faint")!.color);
    expect(notes[0]).toMatch(/only takes faint, light/);
  });

  it("has no wet or dry strokes", () => {
    const { strokes, notes } = run({ brush: "side", tone: "light", width: 20, angle: 40, wet: true, dry: true, start: [0, 0], segments: [{ end: [80, 0] }] });
    expect(strokes[0].wet).toBeUndefined();
    expect(strokes[0].angle).toBe(40);
    expect(strokes[0].load).toBe(1);
    expect(notes.join(" ")).toMatch(/wet ignored.*dry ignored|dry ignored.*wet ignored/);
  });
});

describe("expandMasterStroke (Gearspard)", () => {
  const gearspard = findMaster("gearspard")!;
  const run = (raw: unknown) => {
    const notes: string[] = [];
    return { strokes: expandMasterStroke(gearspard, raw, (m) => notes.push(m)), notes };
  };

  it("rules hard, even pencil lines", () => {
    const { strokes, notes } = run({ brush: "outline", tone: "dark", width: 3, widthEnd: 3, start: [100, 100], segments: [{ end: [300, 100] }] });
    expect(notes).toEqual([]);
    expect(strokes[0]).toMatchObject({ medium: "pencil", shape: "round", hardness: 1, width: 3, widthEnd: 3 });
  });

  it("keeps construction lines faint and outlines thick", () => {
    expect(run({ brush: "construct", tone: "dark", width: 1, start: [0, 0] }).notes[0]).toMatch(/only takes faint/);
    const { strokes, notes } = run({ brush: "outline", tone: "dark", width: 1, start: [0, 0] });
    expect(strokes[0].width).toBe(2);
    expect(notes[0]).toMatch(/clamped to 2/);
  });

  it("has no turning, wet or dry strokes", () => {
    const { strokes, notes } = run({ brush: "thin", tone: "light", width: 1.2, angle: 30, wet: true, dry: true, start: [0, 0], segments: [{ end: [80, 0] }] });
    expect(strokes[0].angle).toBeUndefined();
    expect(strokes[0].wet).toBeUndefined();
    expect(notes.join(" ")).toMatch(/wet ignored/);
    expect(notes.join(" ")).toMatch(/dry ignored/);
  });
});

describe("expandMasterStroke (Zornik, Cottbot, Seurabot, Gougin, Mondroid)", () => {
  const run = (id: string, raw: unknown) => {
    const m = findMaster(id)!;
    const notes: string[] = [];
    return { m, strokes: expandMasterStroke(m, raw, (n) => notes.push(n)), notes };
  };

  it("Zornik paints opaque oil, and the ground tone is the ground", () => {
    const { m, strokes, notes } = run("zornik", { brush: "flat", tone: "ground", width: 60, angle: 90, dry: true, start: [100, 100], segments: [{ end: [200, 100] }] });
    expect(notes).toEqual([]);
    expect(strokes[0]).toMatchObject({ medium: "oil", shape: "flat", color: m.background, angle: 90, load: 0.25 });
  });

  it("Zornik's rigger is for a few lines only", () => {
    const m = findMaster("zornik")!;
    const counts = new Map<string, number>();
    const line = { brush: "rigger", tone: "black", width: 3, start: [0, 0], segments: [{ end: [40, 0] }] };
    for (let i = 0; i < 8; i++) {
      expect(expandMasterStroke(m, line, () => {}, counts)).toHaveLength(1);
      countMasterStroke(m, line, counts);
    }
    expect(expandMasterStroke(m, line, () => {}, counts)).toEqual([]);
  });

  it("Cottbot paints transparent watercolour that can go wet-in-wet", () => {
    const { strokes, notes } = run("cottbot", { brush: "mop", tone: "sky", width: 200, wet: true, start: [0, 100], segments: [{ end: [1000, 100] }] });
    expect(notes).toEqual([]);
    expect(strokes[0]).toMatchObject({ medium: "watercolor", wet: true, width: 200 });
    expect(run("cottbot", { brush: "rigger", tone: "yellow", width: 3, start: [0, 0] }).notes[0]).toMatch(/only takes burnt/);
  });

  it("Seurabot keeps the paper glow for the eraser, and the eraser for the glow", () => {
    const lift = run("seurabot", { brush: "lift", tone: "velvet", width: 40, start: [0, 0] });
    expect(lift.strokes[0].color).toBe(lift.m.background);
    expect(lift.notes[0]).toMatch(/only takes lift/);
    const side = run("seurabot", { brush: "side", tone: "lift", width: 80, angle: 90, start: [0, 0], segments: [{ end: [100, 0] }] });
    expect(side.strokes[0]).toMatchObject({ medium: "charcoal", color: "#2a2726" });
  });

  it("Gougin prints solid black and cuts in the paper colour", () => {
    const block = run("gougin", { brush: "roller", tone: "paper", width: 200, start: [0, 0], segments: [{ end: [500, 0] }] });
    expect(block.strokes[0]).toMatchObject({ medium: "digital", color: "#161412", opacity: 1 });
    expect(block.notes[0]).toMatch(/only takes ink, red/);
    const cut = run("gougin", { brush: "vgouge", tone: "ink", width: 6, widthEnd: 2, start: [0, 0], segments: [{ end: [100, 0] }] });
    expect(cut.strokes[0]).toMatchObject({ medium: "ink", color: cut.m.background, opacity: 1 });
  });

  it.each(["zornik", "cottbot", "seurabot", "gougin", "mondroid"])("%s: every brush gives a stroke that survives sanitizing", (id) => {
    const m = findMaster(id)!;
    const notes: string[] = [];
    for (const b of m.brushes) {
      const tone = b.tones?.[0] ?? m.tones[0].id;
      const raw = { brush: b.id, tone, width: (b.width[0] + b.width[1]) / 2, start: [200, 200], segments: [{ end: [400, 200] }] };
      for (const s of expandMasterStroke(m, raw, (n) => notes.push(n))) {
        expect(sanitizeStroke(s, { canvasWidth: 1024, canvasHeight: 1024, defaults: { medium: m.medium, paper: m.paper } }, (n) => notes.push(n))).not.toBeNull();
      }
    }
    expect(notes).toEqual([]);
  });
});

describe("expandMasterStroke (Mondroid)", () => {
  const mondroid = findMaster("mondroid")!;
  const run = (raw: unknown) => {
    const notes: string[] = [];
    return { strokes: expandMasterStroke(mondroid, raw, (n) => notes.push(n)), notes };
  };

  it("paints flat, crisp primaries", () => {
    const { strokes, notes } = run({ brush: "plane", tone: "red", width: 300, start: [150, 150], segments: [{ end: [400, 150] }] });
    expect(notes).toEqual([]);
    expect(strokes[0]).toMatchObject({ medium: "digital", shape: "square", color: "#d0281e", opacity: 1 });
    expect(run({ brush: "line", tone: "red", width: 12, start: [0, 0], segments: [{ end: [100, 0] }] }).notes[0]).toMatch(/only takes black/);
  });

  it("rules every segment straight and horizontal or vertical", () => {
    const { strokes, notes } = run({
      brush: "line",
      tone: "black",
      width: 14,
      start: [100, 100],
      segments: [{ c1: [150, 140], c2: [250, 60], end: [400, 130] }, { end: [420, 600] }, { end: [401, 601] }],
    });
    expect(strokes[0].segments).toEqual([{ end: [400, 100] }, { end: [400, 600] }, { end: [401, 600] }]);
    expect(notes.join(" ")).toMatch(/curves straightened/);
    expect(notes.join(" ")).toMatch(/snapped to horizontal or vertical/);
  });

  it("snaps a hair's slant without a note", () => {
    const { strokes, notes } = run({ brush: "line", tone: "black", width: 14, start: [-20, 330], segments: [{ end: [1044, 332] }] });
    expect(strokes[0].segments).toEqual([{ end: [1044, 330] }]);
    expect(notes).toEqual([]);
  });

  it("leaves other masters' curves alone", () => {
    const eh = findMaster("eh")!;
    const seg = { c1: [150, 140], c2: [250, 60], end: [400, 130] };
    expect(expandMasterStroke(eh, { brush: "hb", tone: "mid", width: 3, start: [100, 100], segments: [seg] }, () => {})[0].segments).toEqual([seg]);
  });
});
