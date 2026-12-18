import { defineConfig } from "vitest/config";

export default defineConfig({
  define: { __ANIMICHI_DEV_MOCK__: false },
  test: {
    execArgv: ["--no-experimental-webstorage"],
    globalSetup: ["tests/setup/build-integration-output.ts"],
    include: ["tests/integration/**/*.test.ts"],
    testTimeout: 180_000,
  },
});
