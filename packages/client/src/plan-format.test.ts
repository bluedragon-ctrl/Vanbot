import { describe, expect, it } from "vitest";
import { headline, parsePlan, splitItems, splitLeadIn, splitTech } from "./plan-format";

const techOf = (s: string) => splitTech(s).filter((x) => x.tech).map((x) => x.text.trim());
const plainOf = (s: string) => splitTech(s).filter((x) => !x.tech).map((x) => x.text).join("");

describe("parsePlan", () => {
  it("splits the Review / Plan / Now labels", () => {
    const text =
      "Review: the boat hull reads flat; a stray pale blob at (180,700); the sky bands show seams. Plan: step 3 adds wave highlights, step 4 the details. Now: paint over the blob with sea blue, reshape the hull.";
    const s = parsePlan(text);
    expect(s.map((x) => x.kind)).toEqual(["review", "plan", "now"]);
    expect(s[0].items).toEqual(["the boat hull reads flat", "a stray pale blob at (180,700)", "the sky bands show seams"]);
    expect(s[2].items).toEqual(["paint over the blob with sea blue, reshape the hull"]);
  });

  it("puts unlabelled text in the fallback section", () => {
    const s = parsePlan("Sunset over sea, horizon y=560. Sky: opaque bands purple (top) to orange. Wave highlights last.");
    expect(s).toHaveLength(1);
    expect(s[0].kind).toBe("plan");
    expect(s[0].items).toEqual(["Sunset over sea, horizon y=560", "Sky: opaque bands purple (top) to orange", "Wave highlights last"]);
    expect(parsePlan("Quick lay-in.", "study")[0].kind).toBe("study");
  });

  it("keeps text before the first label and reads a Study label", () => {
    const s = parsePlan("Study: soft edges worked, the reeds were too thick. Plan: two passes.", "plan");
    expect(s.map((x) => x.kind)).toEqual(["study", "plan"]);
  });

  it("reads text before a Plan label as what this step paints", () => {
    const s = parsePlan("Sky first, then the sea. Plan: step 2 reviews, step 3 details.");
    expect(s.map((x) => x.kind)).toEqual(["now", "plan"]);
    expect(headline(s)).toBe("Sky first, then the sea");
  });

  it("does not take a lowercase 'plan:' inside a sentence as a label", () => {
    expect(parsePlan("Keep to the plan: sky first.")).toHaveLength(1);
  });

  it("handles labels on their own lines with bullets", () => {
    const s = parsePlan("Review:\n- hull flat\n- blob at (180,700)\nNow:\n1. cover blob\n2. reshape hull");
    expect(s[0].items).toEqual(["hull flat", "blob at (180,700)"]);
    expect(s[1].items).toEqual(["cover blob", "reshape hull"]);
  });
});

describe("splitItems", () => {
  it("splits inline numbered lists", () => {
    expect(splitItems("1) hull flat; 2) blob left 3) seams in sky")).toEqual(["hull flat", "blob left", "seams in sky"]);
  });
  it("does not split inside parentheses or at decimals", () => {
    expect(splitItems("tower (hardness 0.9; crisp) and rock. Sea after")).toEqual(["tower (hardness 0.9; crisp) and rock", "Sea after"]);
  });
  it("returns nothing for empty text", () => {
    expect(splitItems("  ")).toEqual([]);
  });
});

describe("splitTech", () => {
  it("finds coordinates, sizes and parameters", () => {
    expect(techOf("Sun disc at (512,520) d=160 with soft glow")).toEqual(["at (512,520) d=160"]);
    expect(techOf("Sailboat at x~700,y~720: dark hull")).toEqual(["at x~700,y~720"]);
    expect(techOf("crisp tower with red bands (hardness 0.9), darker cliff")).toEqual(["(hardness 0.9)"]);
    expect(techOf("pale sky (y0-400), field (y400-1024)")).toEqual(["(y0-400)", "(y400-1024)"]);
    expect(techOf("Red moon stamp upper-left (330,240, d170)")).toEqual(["(330,240, d170)"]);
  });
  it("leaves ordinary words and numbers alone", () => {
    expect(techOf("add 3 boats, one of 2 sails in step 2")).toEqual([]);
    expect(techOf("a big sun")).toEqual([]);
  });
  it("keeps the text whole", () => {
    const s = "Sun disc at (512,520) d=160 with soft glow";
    expect(splitTech(s).map((x) => x.text).join("")).toBe(s);
    expect(plainOf("Sunset over sea, horizon y=560").trim()).toBe("Sunset over sea, horizon");
  });
});

describe("splitLeadIn", () => {
  it("finds a short lead-in", () => {
    expect(splitLeadIn("Sky: opaque bands")).toEqual(["Sky", "opaque bands"]);
    expect(splitLeadIn("no lead-in here")).toBeNull();
    expect(splitLeadIn("This is a much longer sentence: not a lead-in")).toBeNull();
  });
});

describe("headline", () => {
  it("uses the first Now point without detail", () => {
    const s = parsePlan("Review: hull flat. Now: cover the blob at (180,700) with sea blue; reshape the hull.");
    expect(headline(s)).toBe("cover the blob with sea blue");
  });
  it("drops a word that only names trailing detail", () => {
    expect(headline(parsePlan("Sunset over sea, horizon y=560. Sky next."))).toBe("Sunset over sea");
  });
  it("cuts long text at a word", () => {
    const h = headline(parsePlan("word ".repeat(40)), 30);
    expect(h.endsWith("…")).toBe(true);
    expect(h.length).toBeLessThanOrEqual(31);
  });
});
