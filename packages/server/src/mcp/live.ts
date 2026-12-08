import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { CLIENT_DIST, hasClientBuild } from "../config.js";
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

  return new Promise((resolve) => {
    const server = serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, (info) => {
      const url = `http://localhost:${info.port}/live.html`;
      console.error(`[mcp] live view at ${url}`);
      resolve(url);
    });
    server.on("error", (err: NodeJS.ErrnoException) => {
      // Another VanBot MCP process may already hold the port: paint without a live view.
      console.error(`[mcp] live view not started on port ${port}: ${err.code ?? err.message}`);
      resolve(undefined);
    });
  });
}
