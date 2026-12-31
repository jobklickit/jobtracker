import adapter from "@sveltejs/adapter-node";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vitest/config";

// Component tests are named `*.svelte.test.ts` (runes allowed) and run in a browser-like DOM; every other test runs
// in Node against the test database.
const COMPONENT_TESTS = "src/**/*.svelte.test.ts";

export default defineConfig({
  // Kit's cross-site form check is replaced by src/lib/server/http/csrf.ts, which leaves the token APIs out.
  plugins: [
    sveltekit({
      adapter: adapter(),
      csrf: { trustedOrigins: ["*"] },
      // Scripts only from this origin or with the page's nonce (Kit's own start script, the theme script in app.html).
      // hooks.server.ts adds the other security headers.
      csp: {
        mode: "auto",
        directives: { "script-src": ["self"], "object-src": ["none"], "base-uri": ["self"] },
      },
    }),
  ],
  build: { target: "es2022" },
  // Data files imported with `?inline` (e.g. the common-passwords list in features/accounts/data/).
  assetsInclude: ["**/*.gz"],
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "server",
          include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
          exclude: [COMPONENT_TESTS],
          globalSetup: ["tests/global-setup.ts"],
          // Integration tests share one database per run; files run one after another so truncation cannot race.
          fileParallelism: false,
          testTimeout: 20_000,
        },
      },
      {
        extends: true,
        // Svelte's client runtime (mount, flushSync), not its server renderer.
        resolve: { conditions: ["browser"] },
        test: {
          name: "client",
          include: [COMPONENT_TESTS],
          environment: "happy-dom",
          setupFiles: ["src/lib/ui/test/setup.ts"],
        },
      },
    ],
  },
});
