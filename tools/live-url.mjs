/**
 * Prints the address of the running VanBot MCP server's live view, read from
 * .vanbot-live.json (written by the MCP server, whatever port it got).
 * Exits with 1 and a note on stderr if no live view is running.
 * Usage: node tools/live-url.mjs        (start.bat uses it)
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const file = resolve(root, ".vanbot-live.json");

const notRunning = (why) => {
  console.error(
    `No VanBot live view is running (${why}). It starts with the VanBot MCP server, when the Claude app uses VanBot in a chat.`,
  );
  process.exit(1);
};

let state;
try {
  state = JSON.parse(readFileSync(file, "utf8"));
} catch {
  notRunning("no .vanbot-live.json");
}
if (typeof state?.url !== "string") notRunning(".vanbot-live.json has no url");

// The file can outlive a killed process: check the page actually answers.
try {
  const res = await fetch(state.url, { signal: AbortSignal.timeout(2000) });
  if (!res.ok) notRunning(`${state.url} answered HTTP ${res.status}`);
} catch {
  notRunning(`${state.url} does not answer`);
}
console.log(state.url);
