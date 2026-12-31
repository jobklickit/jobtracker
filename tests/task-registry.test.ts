import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { redefinedTasks } from "../src/lib/server/queue/boss.ts";

describe("task registry", () => {
  it("loads the worker imports in Bun without Vite transforming the modules", () => {
    execFileSync("bun", ["-e", 'import "./src/lib/server/queue/register.ts";'], { timeout: 10_000 });
  });

  it("gives every task its own name", async () => {
    await import("../src/lib/server/queue/register.ts");
    expect(redefinedTasks()).toEqual([]);
  });
});
