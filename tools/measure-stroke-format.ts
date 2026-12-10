/**
 * Compares the full and the compact stroke format on stroke files: how much
 * shorter the `strokes` list is in the compact format.
 *
 *   npm run measure-format -- [file-or-dir ...]     (default: examples/sonnet-tests)
 *
 * With an API key (ANTHROPIC_API_KEY in .env) it also counts real tokens with
 * the token-counting endpoint for MODEL (free; no message is generated).
 * Without one it reports characters only.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { compactStroke, type Stroke } from "@vanbot/shared";
import { config as c } from "../packages/server/src/config.js";

const args = process.argv.slice(2);
const inputs = args.length ? args : ["examples/sonnet-tests"];
const files = inputs.flatMap((p) => {
  const abs = resolve(p);
  return statSync(abs).isDirectory()
    ? readdirSync(abs).filter((f) => f.endsWith(".json")).map((f) => join(abs, f))
    : [abs];
});

/** One stroke per line, as Claude writes them. */
const render = (strokes: unknown[]) => `[\n${strokes.map((s) => JSON.stringify(s)).join(",\n")}\n]`;

const client = c.ANTHROPIC_API_KEY ? new Anthropic({ apiKey: c.ANTHROPIC_API_KEY }) : undefined;
const countTokens = async (text: string) =>
  client
    ? (await client.messages.countTokens({ model: c.MODEL, messages: [{ role: "user", content: text }] })).input_tokens
    : undefined;

let total = { strokes: 0, fullChars: 0, compactChars: 0, fullTokens: 0, compactTokens: 0 };
const pct = (a: number, b: number) => `${(((b - a) / a) * 100).toFixed(0)}%`;
console.log(`file\tstrokes\tfull chars\tcompact chars\tchange${client ? "\tfull tokens\tcompact tokens\tchange" : ""}`);
for (const file of files) {
  const json = JSON.parse(readFileSync(file, "utf8"));
  const strokes = (Array.isArray(json) ? json : json.strokes) as Stroke[];
  const full = render(strokes);
  const compact = render(strokes.map(compactStroke));
  // The count includes a few tokens of message framing; it is the same in both.
  const [ft, ct] = [await countTokens(full), await countTokens(compact)];
  total.strokes += strokes.length;
  total.fullChars += full.length;
  total.compactChars += compact.length;
  if (ft !== undefined && ct !== undefined) {
    total.fullTokens += ft;
    total.compactTokens += ct;
  }
  const name = file.split(/[\\/]/).pop();
  console.log(
    `${name}\t${strokes.length}\t${full.length}\t${compact.length}\t${pct(full.length, compact.length)}${ft !== undefined ? `\t${ft}\t${ct}\t${pct(ft, ct!)}` : ""}`,
  );
}
const t = total;
console.log(
  `TOTAL\t${t.strokes}\t${t.fullChars}\t${t.compactChars}\t${pct(t.fullChars, t.compactChars)}${client ? `\t${t.fullTokens}\t${t.compactTokens}\t${pct(t.fullTokens, t.compactTokens)}` : ""}`,
);
console.log(
  `per stroke: ${(t.fullChars / t.strokes).toFixed(0)} → ${(t.compactChars / t.strokes).toFixed(0)} chars` +
    (client ? `, ${(t.fullTokens / t.strokes).toFixed(1)} → ${(t.compactTokens / t.strokes).toFixed(1)} tokens (${c.MODEL})` : " (set ANTHROPIC_API_KEY for real token counts)"),
);
