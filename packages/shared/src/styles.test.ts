import { describe, expect, it } from "vitest";
import { FIGURE_APPROACHES, FIGURE_GUIDANCE } from "./figures.js";
import { MEDIA } from "@vanbot/paint";
import { MEDIUM_GUIDES } from "./media-guides.js";
import { STYLES, DEFAULT_STYLE_ID, findStyle, paintingMaterials } from "./styles.js";

describe("artists (style personas)", () => {
  it("have unique ids and include the default", () => {
    expect(new Set(STYLES.map((s) => s.id)).size).toBe(STYLES.length);
    expect(findStyle(DEFAULT_STYLE_ID)).toBeDefined();
  });

  it("each pick a known medium and, if any, a figure approach with guidance", () => {
    for (const s of STYLES) {
      expect(MEDIA).toContain(s.defaultMedium);
      if (s.figures === undefined) continue;
      expect(FIGURE_APPROACHES).toContain(s.figures);
      expect(FIGURE_GUIDANCE[s.figures].length).toBeGreaterThan(200);
    }
  });

  it("use every figure approach", () => {
    const used = new Set(STYLES.flatMap((s) => (s.figures ? [s.figures] : [])));
    expect(used).toEqual(new Set(FIGURE_APPROACHES));
  });

  // The vision must hold with any medium; medium technique belongs in MEDIUM_GUIDES
  // or the artist's `own.notes`. ("pastel" is allowed: pastel colours are not the medium.)
  it.each(STYLES.map((s) => [s.id, s] as const))("%s: vision and name do not depend on a medium", (_, s) => {
    const mediumWords = /\b(oil|watercolou?rs?|watercolou?rist|ink|charcoal|pencils?|graphite|gouache|crayon|chalk|conté|digital|stick|bristles?|glaz(e|es|ing))\b/i;
    expect(s.vision).not.toMatch(mediumWords);
    expect(s.name).not.toMatch(mediumWords);
    expect(s.vision).not.toMatch(/`medium`/);
  });
});

describe("medium guides", () => {
  it("cover every medium", () => {
    for (const m of MEDIA) expect(MEDIUM_GUIDES[m].guidance.length).toBeGreaterThan(100);
  });
});

describe("paintingMaterials", () => {
  const find = (id: string) => findStyle(id)!;

  it("keeps the artist's own texture and paper in its own medium", () => {
    expect(paintingMaterials(find("impressionist"))).toEqual({ medium: "oil", own: true, texture: 0.75, paper: "smooth" });
    expect(paintingMaterials(find("sketcher"), "ink")).toEqual({ medium: "ink", own: true, texture: undefined, paper: "cold" });
  });

  it("uses the medium's defaults in another medium", () => {
    expect(paintingMaterials(find("impressionist"), "watercolor")).toEqual({
      medium: "watercolor",
      own: false,
      texture: undefined,
      paper: "cold",
    });
    expect(paintingMaterials(find("charcoal"), "oil")).toEqual({ medium: "oil", own: false, texture: undefined, paper: "smooth" });
  });

  it("gives every artist the same defaults as before the split in its own medium", () => {
    const before: Record<string, [string, number | undefined, string]> = {
      classic: ["oil", 0.3, "smooth"],
      impressionist: ["oil", 0.75, "smooth"],
      watercolor: ["watercolor", undefined, "cold"],
      poster: ["digital", undefined, "smooth"],
      ink: ["ink", undefined, "smooth"],
      realist: ["oil", 0.25, "smooth"],
      pastel: ["pastel", undefined, "cold"],
      naive: ["dry", 0.45, "cold"],
      pencil: ["pencil", undefined, "cold"],
      charcoal: ["charcoal", undefined, "cold"],
      folk: ["oil", 0.15, "smooth"],
      sketcher: ["ink", undefined, "cold"],
      illustrator: ["watercolor", undefined, "cold"],
    };
    for (const s of STYLES) {
      const m = paintingMaterials(s);
      expect([m.medium, m.texture, m.paper], s.id).toEqual(before[s.id]);
    }
  });
});
