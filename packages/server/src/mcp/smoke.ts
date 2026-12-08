/**
 * Checks the built MCP server without a Claude app: starts it like a client
 * would, calls every tool with example strokes and reads the live view.
 *   npm run build && npm run mcp-smoke -w @vanbot/server [outDir]
 * Writes the canvas images it gets back to outDir (default: a temp folder).
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { REPO_ROOT } from "../config.js";

const out = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "vanbot-mcp-")));
mkdirSync(out, { recursive: true });
const livePort = Number(process.env.MCP_LIVE_PORT ?? "8790");
// Hold the live view's port, so the server has to fall back to another one.
const blocker = createServer();
const blocked = await new Promise<boolean>((ok) => {
  blocker.once("error", () => ok(false));
  blocker.listen(livePort, "127.0.0.1", () => ok(true));
});
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [resolve(REPO_ROOT, "packages/server/dist/mcp/index.js")],
  env: { ...(process.env as Record<string, string>), MCP_OUTPUT_DIR: out, MCP_LIVE_PORT: String(livePort) },
  stderr: "inherit",
});
// Declares form support, so new_picture without a style asks: answer like a person would.
const client = new Client({ name: "vanbot-smoke", version: "0.0.0" }, { capabilities: { elicitation: { form: {} } } });
let asked = 0;
client.setRequestHandler(ElicitRequestSchema, () => {
  asked++;
  return { action: "accept", content: { style: "watercolor", medium: "own", paper: "default" } };
});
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

const created = await call("new_picture", {});
const createdText = created.content.map((c) => c.text ?? "").join("\n");
if (asked !== 1 || !createdText.includes("Airy lyricist")) throw new Error("new_picture without a style should ask for the artist and use the answer");
const liveUrl = /Live view: (\S+)/.exec(createdText)?.[1];
if (!liveUrl) throw new Error("new_picture should report the live view address");
const liveOrigin = new URL(liveUrl).origin;
if (blocked && new URL(liveUrl).port === String(livePort)) throw new Error(`port ${livePort} was taken, the live view should fall back`);
console.log(`\nlive view: ${liveUrl}${blocked ? ` (port ${livePort} held by the smoke test)` : ""}`);
const published = JSON.parse(readFileSync(resolve(REPO_ROOT, ".vanbot-live.json"), "utf8")) as { url: string };
if (published.url !== liveUrl) throw new Error(".vanbot-live.json should hold the live view address");
await call("new_picture", { style: "ink" });
if (asked !== 1) throw new Error("new_picture with a style should not ask");
await call("new_picture", { style: "watercolor" });
// Read the live view's first event (the picture state).
const live = await fetch(`${liveOrigin}/mcp-live/events`);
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
const png = await fetch(liveUrl);
console.log(`\nlive.html: HTTP ${png.status}`);
await reader.cancel();
await client.close();
blocker.close();
console.log(`\nOK: images in ${out}`);
process.exit(0);
