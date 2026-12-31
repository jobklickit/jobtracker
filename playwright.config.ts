// End-to-end flows (`bun run test:e2e`, not part of `verify`): a production build, the worker and a fresh database
// `jobklickit_e2e`, all started by tests/e2e/global-setup.ts. Chromium only, the revision @playwright/test pins.
// The `ai-*` flows run against their own server pair with the shared model (project "ai"), skipped without a key.
import { defineConfig, devices } from "@playwright/test";
import { E2E } from "./tests/e2e/settings.ts";

export default defineConfig({
  testDir: "tests/e2e",
  testMatch: "*.spec.ts",
  globalSetup: "./tests/e2e/global-setup.ts",
  fullyParallel: true,
  workers: 4,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: E2E.baseUrl,
    locale: "de-DE",
    timezoneId: "Europe/Berlin",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "offline", testIgnore: "ai-*.spec.ts" },
    {
      name: "ai",
      testMatch: "ai-*.spec.ts",
      use: { baseURL: E2E.aiBaseUrl },
      // Real model calls: a few seconds to a minute each, at most two accounts calling at once.
      workers: 2,
      timeout: 300_000,
    },
  ],
});
