/**
 * Prints how to add the VanBot MCP server to the Claude desktop app and to
 * Claude Code, with the absolute paths of this checkout.
 * Usage: npm run mcp-config
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entry = resolve(root, "packages/server/dist/mcp/index.js");
const live = resolve(root, "packages/client/dist/live.html");
const node = process.execPath;

const entryJson = { command: node, args: [entry] };
console.log(`Claude desktop app: open Settings → Developer → Edit Config, and add this under "mcpServers"
(merge it with any servers already there), then quit and restart the app:

${JSON.stringify({ mcpServers: { vanbot: entryJson } }, null, 2)}

Claude Code:

claude mcp add vanbot -- "${node}" "${entry}"
`);
if (!existsSync(entry) || !existsSync(live)) {
  console.log("Not built yet: run `npm run build` first (and again after changing the code).");
}
