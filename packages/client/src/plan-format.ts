/**
 * Display-only formatting of the painter's notes (the `plan` field of each
 * paint call). Nothing here changes what Claude writes or sees: the plan text
 * is parsed heuristically for the browser, and text that does not fit the
 * expected shape is shown as one plain item.
 */

export type SectionKind = "study" | "review" | "plan" | "now";

export interface PlanSection {
  kind: SectionKind;
  /** Label as shown: "Review", "Plan", "Now", "Study". */
  label: string;
  /** The section's points; one item = shown as a paragraph. */
  items: string[];
}

/** One run of an item's text: `tech` = coordinates, sizes and brush parameters. */
export interface Segment {
  text: string;
  tech: boolean;
}

const LABELS: Record<string, SectionKind> = { study: "study", review: "review", plan: "plan", now: "now" };
// The labels the prompt asks for ("Review: ... Plan: ... Now: ..."), and "Study: ..." after a draft.
// Capitalized, at the start or after whitespace or punctuation, so "plan:" inside a sentence is not one.
const LABEL_RE = /(^|[\s.;:!?)])(Study|Review|Plan|Now|STUDY|REVIEW|PLAN|NOW)\s*:\s*/g;

/**
 * Splits a plan into its labelled sections. Text before the first label (or a
 * plan without labels) goes to a section of `fallback` kind, except before a
 * "Plan:" label of that kind: then it says what this step paints ("Now").
 */
export function parsePlan(text: string, fallback: SectionKind = "plan"): PlanSection[] {
  const marks: { kind: SectionKind; start: number; end: number }[] = [];
  for (const m of text.matchAll(LABEL_RE)) {
    const start = m.index + m[1].length;
    marks.push({ kind: LABELS[m[2].toLowerCase()], start, end: m.index + m[0].length });
  }
  const sections: PlanSection[] = [];
  const add = (kind: SectionKind, body: string) => {
    const items = splitItems(body);
    if (items.length) sections.push({ kind, label: labelOf(kind), items });
  };
  const lead = marks.some((m) => m.kind === fallback) && fallback === "plan" && !marks.some((m) => m.kind === "now") ? "now" : fallback;
  add(lead, text.slice(0, marks[0]?.start ?? text.length));
  marks.forEach((m, i) => add(m.kind, text.slice(m.end, marks[i + 1]?.start ?? text.length)));
  return sections;
}

function labelOf(kind: SectionKind): string {
  return kind[0].toUpperCase() + kind.slice(1);
}

/**
 * Splits a section's text into points: by lines when it has several, else by
 * an inline numbered list ("1) ... 2) ..."), else by sentences and semicolons
 * outside parentheses. Bullet and number markers are dropped.
 */
export function splitItems(body: string): string[] {
  const clean = (s: string) => s.replace(/^\s*(?:[-*•–]|\(?\d{1,2}[.)])\s+/, "").trim().replace(/^[,;]\s*/, "");
  const raw = body.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  if (raw.length > 1) return raw.map(clean).filter(Boolean).map(stripEndDot);
  if (!raw.length) return [];
  const numbered = splitNumbered(raw[0]);
  if (numbered) return numbered.map(stripEndDot);
  const one = clean(raw[0]);
  return splitOutsideParens(one).map((s) => stripEndDot(s.trim())).filter(Boolean);
}

/** "1) a 2) b 3) c" or "(1) a (2) b" → ["a", "b", "c"]; null unless numbered 1, 2, ... in order. */
function splitNumbered(s: string): string[] | null {
  const re = /(?:^|\s)\(?(\d{1,2})\)\s+/g;
  const hits = [...s.matchAll(re)];
  if (hits.length < 2 || hits.some((h, i) => Number(h[1]) !== i + 1)) return null;
  const head = s.slice(0, hits[0].index).trim();
  const items = hits.map((h, i) => s.slice(h.index + h[0].length, hits[i + 1]?.index ?? s.length).trim().replace(/[;,]$/, ""));
  return head ? [head, ...items] : items;
}

/** Splits at "; " and at sentence ends (". " before a capital), never inside parentheses or brackets. */
function splitOutsideParens(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "(" || c === "[") depth++;
    else if ((c === ")" || c === "]") && depth > 0) depth--;
    else if (depth === 0) {
      const sentenceEnd = (c === "." || c === "!" || c === "?") && /\s/.test(s[i + 1] ?? "") && /[A-Z("“]/.test(s.slice(i + 1).trimStart()[0] ?? "");
      if (c === ";" || sentenceEnd) {
        out.push(s.slice(from, c === ";" ? i : i + 1));
        from = i + 1;
      }
    }
  }
  out.push(s.slice(from));
  return out;
}

function stripEndDot(s: string): string {
  return s.replace(/(?<!\.)\.$/, "");
}

const NUM = String.raw`-?\d+(?:\.\d+)?`;
const LEAD = String.raw`(?:(?:at|to|from|near|around|of|with)\s+)?`;
const TECH_RE = new RegExp(
  [
    // (512,520) · (330,240, d170) · [12, 40]
    String.raw`${LEAD}[(\[]\s*${NUM}\s*,\s*${NUM}(?:\s*,\s*[a-z]{0,3}\s*[=~]?\s*${NUM})*\s*[)\]]`,
    // y=560 · x~700 · d=160
    String.raw`${LEAD}\b[a-zA-Z]{1,2}\s*[=~≈]\s*${NUM}(?:\s*[-–]\s*${NUM})?(?:\s*px)?`,
    // y 60-450 · x450-570 · y0-400
    String.raw`${LEAD}\b[xyXY]\s?${NUM}\s*[-–]\s*${NUM}\b`,
    // d170 · y400
    String.raw`\b[xydwr]\d+\b`,
    // hardness 0.9 · opacity=0.4 · width 12px
    String.raw`\b(?:hardness|opacity|softness|alpha|flow|wetness|grain|width|radius|size|spacing|jitter|angle)\s*[=:]?\s*${NUM}(?:\s*(?:px|%|°))?`,
    // 120px · 30%
    String.raw`\b${NUM}\s*(?:px|°)`,
  ].join("|"),
  "g",
);

/**
 * Splits an item into plain text and technical detail (coordinates, sizes,
 * brush parameters), so the display can mute or hide the detail. Parentheses
 * that hold only detail are part of it, so hiding it leaves no empty "( )".
 */
export function splitTech(text: string): Segment[] {
  const ranges: [number, number][] = [];
  for (const m of text.matchAll(TECH_RE)) {
    const prev = ranges.at(-1);
    const start = m.index;
    const end = start + m[0].length;
    // Merge with the previous detail when only separators lie between ("x~700,y~720").
    if (prev && /^[\s,;/]*$/.test(text.slice(prev[1], start))) prev[1] = end;
    else ranges.push([start, end]);
  }
  for (const r of ranges) {
    // "(hardness 0.9)" → the whole parenthesis.
    const before = text.slice(0, r[0]);
    const after = text.slice(r[1]);
    const open = /\s*\(\s*$/.exec(before);
    const close = /^\s*\)/.exec(after);
    if (open && close) {
      r[0] -= open[0].length;
      r[1] += close[0].length;
    } else if (/^[\s,]*$/.test(after) || /^,/.test(after)) {
      // Trailing detail: take the comma before it ("..., y=560") so hiding leaves no dangling comma.
      const comma = /,\s*$/.exec(before);
      if (comma && /^\s*$/.test(after)) r[0] -= comma[0].length;
    }
  }
  const out: Segment[] = [];
  let at = 0;
  for (const [s, e] of ranges) {
    if (s > at) out.push({ text: text.slice(at, s), tech: false });
    out.push({ text: text.slice(s, e), tech: true });
    at = e;
  }
  if (at < text.length) out.push({ text: text.slice(at), tech: false });
  return out;
}

/** "Sky: opaque bands ..." → ["Sky", "opaque bands ..."]; a short lead-in before a colon. */
export function splitLeadIn(item: string): [string, string] | null {
  const m = /^([A-Z][\w'/ -]{0,28}?):\s+(\S.*)$/s.exec(item);
  return m && m[1].split(" ").length <= 4 ? [m[1], m[2]] : null;
}

/**
 * A one-line title for a step: the first point of what it paints ("Now"),
 * else of its first section, without technical detail, cut to `max` chars.
 */
export function headline(sections: PlanSection[], max = 90): string {
  const sec = sections.find((s) => s.kind === "now") ?? sections[0];
  if (!sec) return "";
  const segs = splitTech(sec.items[0]);
  // "..., horizon y=560" → "...": a lone word before trailing detail only names it.
  if (segs.length > 1 && segs.at(-1)!.tech) segs.at(-2)!.text = segs.at(-2)!.text.replace(/,\s*[a-z]+\s*$/, "");
  const plain = segs
    .filter((s) => !s.tech)
    .map((s) => s.text)
    .join("")
    .replace(/\s+([,.;:)])/g, "$1")
    .replace(/\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max * 0.6)).replace(/[\s,;:]+$/, "")}…`;
}
