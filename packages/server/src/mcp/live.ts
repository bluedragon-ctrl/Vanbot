import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { CLIENT_DIST, hasClientBuild, REPO_ROOT } from "../config.js";

/** Where the running MCP server publishes its live view address (gitignored). */
export const LIVE_URL_FILE = resolve(REPO_ROOT, ".vanbot-live.json");
/** One file per running MCP server (<pid>.json), so all live views can be listed. */
export const LIVE_DIR = resolve(REPO_ROOT, ".vanbot-live");
import type { Studio, StudioEvent } from "./studio.js";

/**
 * The live view: a small local web server. The page (packages/client/live.html)
 * listens to /mcp-live/events and paints every `paint` call with the brush
 * engine as it arrives. Serves the built client; in development the Vite dev
 * server proxies /mcp-live here instead.
 */
export function startLiveView(studio: Studio, port: number): Promise<string | undefined> {
  const app = new Hono();

  app.get("/mcp-live/events", (ctx) =>
    streamSSE(ctx, async (out) => {
      // Queue events, so a burst is written in order.
      let chain = Promise.resolve();
      const send = (e: StudioEvent) => {
        chain = chain.then(() => out.writeSSE({ data: JSON.stringify(e) })).catch(() => {});
      };
      send({ type: "reset", info: studio.info(), calls: studio.calls });
      const off = studio.on(send);
      const ping = setInterval(() => send({ type: "info", info: studio.info() }), 25000);
      await new Promise<void>((resolve) => out.onAbort(resolve));
      clearInterval(ping);
      off();
    }),
  );

  app.get("/mcp-live/canvas.png", (ctx) => {
    ctx.header("cache-control", "no-store");
    return ctx.body(new Uint8Array(studio.png(false)), 200, { "content-type": "image/png" });
  });

  if (hasClientBuild()) {
    app.get("/", (ctx) => ctx.redirect("/live.html"));
    app.use("/*", serveStatic({ root: CLIENT_DIST }));
  } else {
    app.get("/", (ctx) =>
      ctx.text("The live view page is not built yet: run `npm run build` in the VanBot folder, then restart the MCP server.", 503),
    );
  }

  return listenWithFallback(app, port).then((url) => {
    if (url) publishLiveUrl(url);
    return url;
  });
}

/** Ports tried in order: the configured one, the next few, then any free port. */
const FALLBACK_TRIES = 10;

/**
 * Listens on `port`; if it is taken (another VanBot MCP process, e.g. one per
 * Claude app or a leftover from an earlier session), tries the next ports and
 * finally lets the OS pick a free one.
 */
async function listenWithFallback(app: Hono, port: number): Promise<string | undefined> {
  const candidates = [...Array.from({ length: FALLBACK_TRIES }, (_, i) => port + i).filter((p) => p <= 65535), 0];
  for (const p of candidates) {
    const result = await tryListen(app, p);
    if (typeof result === "number") {
      const url = `http://localhost:${result}/live.html`;
      console.error(`[mcp] live view at ${url}${result !== port ? ` (port ${port} was taken)` : ""}`);
      return url;
    }
    if (result !== "EADDRINUSE") {
      console.error(`[mcp] live view not started on port ${p}: ${result}`);
      return undefined;
    }
  }
  console.error(`[mcp] live view not started: no free port found`);
  return undefined;
}

/** Resolves with the bound port, or the error code. */
function tryListen(app: Hono, port: number): Promise<number | string> {
  return new Promise((resolve) => {
    const server = serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, (info) => resolve(info.port));
    server.once("error", (err: NodeJS.ErrnoException) => {
      server.close();
      resolve(err.code ?? err.message);
    });
  });
}

/**
 * Writes the live view's address to LIVE_URL_FILE so start.bat (via
 * tools/live-url.mjs) can open it, whatever port it got. The newest MCP
 * process wins; the file is removed when this process exits, unless a newer
 * one has taken it over. Each process also writes LIVE_DIR/<pid>.json with its
 * parent's pid, so tools/live-url.mjs can list every live view and stop
 * servers whose Claude app is gone.
 */
function publishLiveUrl(url: string): void {
  const own = JSON.stringify({ url, pid: process.pid, ppid: process.ppid, started: new Date().toISOString() });
  const ownFile = resolve(LIVE_DIR, `${process.pid}.json`);
  try {
    writeFileSync(LIVE_URL_FILE, own);
    mkdirSync(LIVE_DIR, { recursive: true });
    writeFileSync(ownFile, own);
  } catch (err) {
    console.error(`[mcp] could not publish the live view address: ${(err as Error).message}`);
  }
  process.on("exit", () => {
    try {
      if (readFileSync(LIVE_URL_FILE, "utf8") === own) unlinkSync(LIVE_URL_FILE);
    } catch {
      // already gone
    }
    try {
      unlinkSync(ownFile);
    } catch {
      // already gone
    }
  });
}
