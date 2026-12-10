import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { config, hasClientBuild } from "./config.js";

if (!config.ANTHROPIC_API_KEY) {
  console.warn("[vanbot] ANTHROPIC_API_KEY is not set in .env – /api/paint will fail until it is.");
}

const app = createApp(config);

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1"]);
const local = LOOPBACK.has(config.HOST);

serve({ fetch: app.fetch, port: config.PORT, hostname: config.HOST }, (info) => {
  console.log(`[vanbot] API listening on http://localhost:${info.port}${local ? "" : ` (HOST=${config.HOST}: reachable from the network)`}`);
  if (!local && !config.APP_PASSWORD) {
    console.warn("[vanbot] HOST opens the server to the network and APP_PASSWORD is empty: anyone who can reach it can spend your API credit.");
  }
  if (hasClientBuild()) console.log(`[vanbot] serving the built client at http://localhost:${info.port}/`);
  if (config.APP_PASSWORD) console.log("[vanbot] APP_PASSWORD is set: /api requests need the x-app-password header");
});
