import { defineConfig } from "vitest/config";

export default defineConfig({
  // Use @vanbot/paint's TypeScript sources directly (no build step needed for tests).
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
});
