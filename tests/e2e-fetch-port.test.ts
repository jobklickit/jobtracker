// E2E_FETCH_PORT sends every listing fetch to a local fixture server, so it must never take effect outside the
// end-to-end run: only on a database whose name ends in `_e2e`, and a loud refusal anywhere else.
import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "../src/lib/server/env.ts";

afterEach(() => vi.unstubAllEnvs());

describe("E2E_FETCH_PORT", () => {
  it("is off when unset or out of range", () => {
    vi.stubEnv("E2E_FETCH_PORT", "");
    expect(env.e2eFetchPort).toBeUndefined();
    vi.stubEnv("E2E_FETCH_PORT", "70000");
    vi.stubEnv("POSTGRES_DB", "jobklickit_e2e");
    expect(env.e2eFetchPort).toBeUndefined();
  });

  it("applies on an end-to-end database", () => {
    vi.stubEnv("E2E_FETCH_PORT", "4518");
    vi.stubEnv("POSTGRES_DB", "jobklickit_e2e");
    expect(env.e2eFetchPort).toBe(4518);
  });

  it("refuses on any other database", () => {
    vi.stubEnv("E2E_FETCH_PORT", "4518");
    vi.stubEnv("POSTGRES_DB", "jobtracker");
    expect(() => env.e2eFetchPort).toThrow(/end-to-end tests only/);
    vi.stubEnv("POSTGRES_DB", "jobklickit_e2e_copy");
    expect(() => env.e2eFetchPort).toThrow(/not an \*_e2e database/);
  });
});
