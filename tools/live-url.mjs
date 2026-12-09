/**
 * Finds the running VanBot MCP servers' live views and prints the address to
 * open: the newest one. Every MCP server writes .vanbot-live/<pid>.json (its
 * address, its own pid and its parent's, the Claude app that started it).
 *
 * On the way it cleans up:
 *  - a file whose server is no longer running is deleted;
 *  - a server whose Claude app is gone (a leftover holding a live view port)
 *    is stopped, so the next one gets the usual port back.
 *
 * stdout: the address to open (only that, start.bat reads it).
 * stderr: notes, and the list of all live views when there is more than one.
 * Exits with 1 if no live view is running.
 * Usage: node tools/live-url.mjs        (start.bat uses it)
 */
import { readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dir = resolve(root, ".vanbot-live");
const latestFile = resolve(root, ".vanbot-live.json");

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
};

const answers = async (url) => {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
  }
};

const remove = (file) => {
  try {
    unlinkSync(file);
  } catch {
    // already gone
  }
};

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
};

// Servers listed in .vanbot-live/, plus the one in .vanbot-live.json (written
// by servers from before .vanbot-live/ existed too).
const entries = new Map();
let names = [];
try {
  names = readdirSync(dir).filter((n) => n.endsWith(".json"));
} catch {
  // no folder yet
}
for (const name of names) {
  const file = resolve(dir, name);
  const state = readJson(file);
  if (typeof state?.url !== "string" || typeof state?.pid !== "number") remove(file);
  else entries.set(state.pid, { ...state, file });
}
const latest = readJson(latestFile);
if (typeof latest?.url === "string" && typeof latest?.pid === "number" && !entries.has(latest.pid)) {
  entries.set(latest.pid, latest);
}

const running = [];
for (const e of entries.values()) {
  if (!alive(e.pid)) {
    if (e.file) remove(e.file);
    continue;
  }
  if (typeof e.ppid === "number" && !alive(e.ppid)) {
    // Its Claude app is gone. Make sure the pid is still that server (pids get
    // reused) by checking its live view answers, then stop it.
    if (await answers(e.url)) {
      try {
        process.kill(e.pid);
        console.error(`Stopped a leftover VanBot MCP server (pid ${e.pid}, ${e.url}): its Claude app is gone.`);
      } catch (err) {
        console.error(`Could not stop the leftover VanBot MCP server (pid ${e.pid}): ${err.message}`);
        continue;
      }
    }
    if (e.file) remove(e.file);
    continue;
  }
  if (await answers(e.url)) running.push(e);
}

if (!running.length) {
  remove(latestFile);
  console.error(
    "No VanBot live view is running. It starts with the VanBot MCP server, when the Claude app uses VanBot in a chat.",
  );
  process.exit(1);
}

running.sort((a, b) => String(b.started).localeCompare(String(a.started)));
// Keep .vanbot-live.json (the Vite dev server proxies to it) on a running one.
if (!running.some((e) => e.pid === latest?.pid)) {
  const { file: _file, ...newest } = running[0];
  writeFileSync(latestFile, JSON.stringify(newest));
}
if (running.length > 1) {
  console.error(`${running.length} VanBot live views are running (one per Claude chat or session using VanBot):`);
  for (const [i, e] of running.entries()) {
    console.error(`  ${e.url}   started ${new Date(e.started).toLocaleString()}${i === 0 ? "   <- newest, opening this one" : ""}`);
  }
}
console.log(running[0].url);
