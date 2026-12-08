/**
 * Checks the built MCP server without a Claude app: starts it like a client
 * would, calls every tool with example strokes and reads the live view.
 *   npm run build && npm run mcp-smoke -w @vanbot/server [outDir]
 * Writes the canvas images it gets back to outDir (default: a temp folder).
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { REPO_ROOT } from "../config.js";

const out = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "vanbot-mcp-")));
mkdirSync(out, { recursive: true });
const livePort = process.env.MCP_LIVE_PORT ?? "8790";
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [resolve(REPO_ROOT, "packages/server/dist/mcp/index.js")],
  env: { ...(process.env as Record<string, string>), MCP_OUTPUT_DIR: out, MCP_LIVE_PORT: livePort },
  stderr: "inherit",
});
const client = new Client({ name: "vanbot-smoke", version: "0.0.0" });
await client.connect(transport);

type Content = { type: string; text?: string; data?: string };
let images = 0;
async function call(name: string, args: Record<string, unknown> = {}) {
  const res = (await client.callTool({ name, arguments: args })) as { content: Content[]; isError?: boolean };
  const texts = res.content.filter((c) => c.type === "text").map((c) => c.text ?? "");
  for (const c of res.content) {
    if (c.type === "image" && c.data) writeFileSync(join(out, `${++images}-${name}.png`), Buffer.from(c.data, "base64"));
  }
  const imgs = res.content.filter((c) => c.type === "image").length;
  console.log(`\n== ${name}${res.isError ? " (error)" : ""}: ${imgs} image(s)\n${texts.join("\n---\n").slice(0, 400)}`);
  return res;
}

const tools = await client.listTools();
console.log("tools:", tools.tools.map((t) => t.name).join(", "));

const premature = await call("begin_instruction", { instruction: "too early" });
if (!premature.isError) throw new Error("begin_instruction before new_picture should fail");

await call("new_picture", { style: "watercolor" });
// Read the live view's first event (the picture state).
const live = await fetch(`http://localhost:${livePort}/mcp-live/events`);
const reader = live.body!.getReader();
const first = new TextDecoder().decode((await reader.read()).value);
console.log(`\nlive view first event: ${first.slice(0, 160)}…`);

await call("begin_instruction", { instruction: "paint a few shapes" });
const strokes = JSON.parse(readFileSync(resolve(REPO_ROOT, "examples/shapes.json"), "utf8"));
const step1 = await call("paint", { plan: "Shapes first.", strokes, done: true });
if (!step1.content.some((c) => c.type === "image")) throw new Error("done before MIN_STEPS should continue with the canvas");
const live2 = new TextDecoder().decode((await reader.read()).value);
console.log(`\nlive view after paint: ${live2.slice(0, 120)}…`);
await call("paint", { plan: "One dot.", strokes: [{ color: "#ff0000", width: 60, start: [512, 512] }], done: false });
await call("undo");
await call("get_canvas", { grid: false });
await call("save_picture", { name: "smoke" });
const png = await fetch(`http://localhost:${livePort}/live.html`);
console.log(`\nlive.html: HTTP ${png.status}`);
await reader.cancel();
await client.close();
console.log(`\nOK: images in ${out}`);
process.exit(0);
