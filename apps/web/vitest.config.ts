import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: { "server-only": path.resolve(__dirname, "src/test/server-only-stub.ts"), "@": path.resolve(__dirname, "src") },
  },
  test: {
    include: ["src/**/*.test.ts"],
    exclude: ["e2e/**", "node_modules/**"],
    fileParallelism: false,
    testTimeout: 60_000,
  },
});
