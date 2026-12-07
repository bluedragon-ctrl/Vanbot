import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { config, hasClientBuild } from "./config.js";

if (!config.ANTHROPIC_API_KEY) {
  console.warn("[vanbot] ANTHROPIC_API_KEY is not set in .env – /api/paint will fail until it is.");
}

const app = createApp(config);

serve({ fetch: app.fetch, port: config.PORT }, (info) => {
  console.log(`[vanbot] API listening on http://localhost:${info.port}`);
  if (hasClientBuild()) console.log(`[vanbot] serving the built client at http://localhost:${info.port}/`);
  if (config.APP_PASSWORD) console.log("[vanbot] APP_PASSWORD is set: /api requests need the x-app-password header");
});
