/**
 * Incremental scanner for a streamed JSON object such as the `paint` tool
 * input `{ "plan": ..., "medium": ..., "strokes": [ {...}, {...} ], "done": ... }`.
 *
 * Feed it the raw JSON text in chunks as it arrives. It reports each element
 * of one array field (`itemsKey`) as soon as that element's closing brace has
 * arrived, and every other top-level field once its value is complete. Only
 * complete text is ever parsed, so a cut-off element (the stream stopped at
 * the token limit) is never reported. Elements that are not valid JSON are
 * reported as invalid instead of stopping the scan.
 */
export type ScanEvent =
  | { type: "item"; value: unknown }
  | { type: "invalidItem" }
  | { type: "field"; key: string; value: unknown };

const isSpace = (ch: string) => ch === " " || ch === "\n" || ch === "\r" || ch === "\t";

export class JsonObjectScanner {
  private buf = "";
  private pos = 0;
  /** Open brackets, "{" or "[". The root object is depth 1. */
  private stack: string[] = [];
  private inString = false;
  private escape = false;
  private stringStart = -1;
  /** Where the root object is: before a key, before its colon, or in a value. */
  private rootState: "key" | "colon" | "value" = "key";
  private key: string | null = null;
  private valueStart = -1;
  private inItems = false;
  private itemStart = -1;

  constructor(private readonly itemsKey: string) {}

  /** Number of characters received so far. */
  get length(): number {
    return this.buf.length;
  }

  push(chunk: string): ScanEvent[] {
    this.buf += chunk;
    const out: ScanEvent[] = [];
    const b = this.buf;
    for (; this.pos < b.length; this.pos++) {
      const ch = b[this.pos];
      if (this.inString) {
        if (this.escape) this.escape = false;
        else if (ch === "\\") this.escape = true;
        else if (ch === '"') {
          this.inString = false;
          if (this.stack.length === 1 && this.rootState === "key") {
            this.key = parseOr(b.slice(this.stringStart, this.pos + 1), null) as string | null;
            this.rootState = "colon";
          }
        }
        continue;
      }
      const depth = this.stack.length;
      if (depth === 1 && this.rootState === "value" && this.valueStart < 0 && !isSpace(ch)) {
        this.valueStart = this.pos;
        if (this.key === this.itemsKey && ch === "[") this.inItems = true;
      }
      switch (ch) {
        case '"':
          this.inString = true;
          this.stringStart = this.pos;
          break;
        case "{":
        case "[":
          this.stack.push(ch);
          if (this.inItems && this.stack.length === 3 && ch === "{") this.itemStart = this.pos;
          break;
        case "}":
        case "]": {
          this.stack.pop();
          const d = this.stack.length;
          if (this.inItems && d === 2 && ch === "}" && this.itemStart >= 0) {
            const text = b.slice(this.itemStart, this.pos + 1);
            this.itemStart = -1;
            try {
              out.push({ type: "item", value: JSON.parse(text) });
            } catch {
              out.push({ type: "invalidItem" });
            }
          } else if (this.inItems && d === 1) {
            this.inItems = false;
          } else if (d === 0) {
            this.endValue(out);
          }
          break;
        }
        case ":":
          if (depth === 1 && this.rootState === "colon") {
            this.rootState = "value";
            this.valueStart = -1;
          }
          break;
        case ",":
          if (depth === 1) {
            this.endValue(out);
            this.rootState = "key";
          }
          break;
      }
    }
    return out;
  }

  /** The current top-level value ends at `this.pos` (a comma or the root's closing brace). */
  private endValue(out: ScanEvent[]) {
    if (this.rootState === "value" && this.valueStart >= 0 && this.key !== null && this.key !== this.itemsKey) {
      const raw = this.buf.slice(this.valueStart, this.pos);
      try {
        out.push({ type: "field", key: this.key, value: JSON.parse(raw) });
      } catch {
        /* not valid JSON: ignore the field */
      }
    }
    this.valueStart = -1;
    this.key = null;
  }
}

function parseOr(text: string, fallback: unknown): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}
