import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, defaultClientConditions, loadEnv } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");

export default defineConfig(({ mode }) => {
  // The single .env lives at the repo root; we only need the ports for the proxy.
  const env = loadEnv(mode, repoRoot, "");
  const apiPort = env.PORT || "8787";
  return {
    resolve: {
      // Use @vanbot/shared's TypeScript sources directly (no build step in dev).
      conditions: ["source", ...defaultClientConditions],
    },
    server: {
      port: 5173,
      proxy: {
        "/api": `http://localhost:${apiPort}`,
        // Live view of the MCP server (npm run mcp).
        "/mcp-live": `http://localhost:${env.MCP_LIVE_PORT || "8790"}`,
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
