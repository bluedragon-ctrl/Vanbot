import { describe, expect, it } from "vitest";
import { JsonObjectScanner, type ScanEvent } from "./json-stream.js";

/** Feed `text` in chunks of `size` characters and collect all events. */
function scan(text: string, size: number): ScanEvent[] {
  const s = new JsonObjectScanner("strokes");
  const out: ScanEvent[] = [];
  for (let i = 0; i < text.length; i += size) out.push(...s.push(text.slice(i, i + size)));
  return out;
}

const input = {
  plan: 'Sky first, then a "red" sun {not a brace} [nor a bracket], escaped \\ backslash',
  medium: "watercolor",
  strokes: [
    { color: "#112233", width: 40, start: [10, 20], segments: [{ c1: [1, 2], c2: [3, 4], end: [5, 6] }] },
    { color: "#abcdef", width: 5, start: [0, 0] },
    { color: "#ffffff", width: 300, start: [512, 512], wet: true, seed: -3 },
  ],
  done: false,
};

describe("JsonObjectScanner", () => {
  for (const size of [1, 2, 7, 64, 100000]) {
    it(`reports fields and items in order (chunks of ${size})`, () => {
      for (const text of [JSON.stringify(input), JSON.stringify(input, null, 2)]) {
        expect(scan(text, size)).toEqual([
          { type: "field", key: "plan", value: input.plan },
          { type: "field", key: "medium", value: "watercolor" },
          ...input.strokes.map((value) => ({ type: "item", value })),
          { type: "field", key: "done", value: false },
        ]);
      }
    });
  }

  it("reports each item as soon as its closing brace arrives", () => {
    const s = new JsonObjectScanner("strokes");
    expect(s.push('{"strokes": [{"color": "#000000", "width": 1, "start": [1, 2]')).toEqual([]);
    expect(s.push("}")).toEqual([{ type: "item", value: { color: "#000000", width: 1, start: [1, 2] } }]);
    expect(s.push(', {"color": "#fff"')).toEqual([]);
  });

  it("never reports a cut-off item or field", () => {
    const text = JSON.stringify(input);
    const cut = text.slice(0, text.indexOf('"#ffffff"') + 5);
    const events = scan(cut, 3);
    expect(events.filter((e) => e.type === "item")).toHaveLength(2);
    expect(events.some((e) => e.type === "field" && e.key === "done")).toBe(false);
  });

  it("reports invalid items without stopping", () => {
    const events = scan('{"strokes": [{"color": #12}, {"width": 2}], "done": true}', 5);
    expect(events).toEqual([
      { type: "invalidItem" },
      { type: "item", value: { width: 2 } },
      { type: "field", key: "done", value: true },
    ]);
  });

  it("ignores items that are not objects and nested objects elsewhere", () => {
    const events = scan('{"meta": {"strokes": [{"x": 1}]}, "strokes": ["a", 3, {"ok": 1}]}', 4);
    expect(events).toEqual([
      { type: "field", key: "meta", value: { strokes: [{ x: 1 }] } },
      { type: "item", value: { ok: 1 } },
    ]);
  });
});
