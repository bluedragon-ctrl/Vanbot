import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, defaultClientConditions, loadEnv } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");

/**
 * The MCP server falls back to another port when MCP_LIVE_PORT is taken and
 * writes the one it got to .vanbot-live.json. Read once when Vite starts.
 */
function mcpLivePort(configured: string): string {
  try {
    const { url } = JSON.parse(readFileSync(resolve(repoRoot, ".vanbot-live.json"), "utf8")) as { url: string };
    return new URL(url).port || configured;
  } catch {
    return configured;
  }
}

export default defineConfig(({ mode }) => {
  // The single .env lives at the repo root; we only need the ports for the proxy.
  const env = loadEnv(mode, repoRoot, "");
  const apiPort = env.PORT || "8787";
  // The API listens on HOST (default 127.0.0.1); a wildcard address is reached through loopback.
  const host = env.HOST?.trim() || "127.0.0.1";
  const apiHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host.includes(":") ? `[${host}]` : host;
  return {
    resolve: {
      // Use @vanbot/shared's TypeScript sources directly (no build step in dev).
      conditions: ["source", ...defaultClientConditions],
    },
    server: {
      port: 5173,
      proxy: {
        "/api": `http://${apiHost}:${apiPort}`,
        // Live view of the MCP server (npm run mcp), on the port it actually got.
        "/mcp-live": `http://localhost:${mcpLivePort(env.MCP_LIVE_PORT || "8790")}`,
      },
    },
    build: {
      outDir: "dist",
      emptyOutDir: true,
      rollupOptions: {
        input: {
          main: resolve(here, "index.html"),
          test: resolve(here, "test.html"),
          live: resolve(here, "live.html"),
        },
      },
    },
  };
});
