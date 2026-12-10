import { defineConfig } from "vitest/config";

export default defineConfig({
  // Use the workspace packages's TypeScript sources directly (no build step needed for tests).
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
});
