// The AI access boundary against a real database, every model call answered by the fake model.
import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  aiStatus,
  ANOTHER_RUNNING,
  askAi,
  HOURLY_LIMIT,
  NoAiError,
  NOT_CONFIGURED,
  withAi,
  type AiRequest,
} from "../src/lib/server/ai/client.ts";
import { ROUTE_KEY_REQUIRED } from "../src/lib/server/ai/config.ts";
import { encryptSecret } from "../src/lib/server/ai/crypto.ts";
import { removeFakeModel, useFakeModel, type FakeModel } from "../src/lib/server/ai/fake.ts";
import { ENDPOINT_NOT_ALLOWED } from "../src/lib/server/ai/providers.ts";
import { usageMonth } from "../src/lib/server/ai/usage.ts";
import * as schema from "../src/lib/server/db/schema/index.ts";
import { createJob, createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

const ENV = ["SHARED_LLM_FREE_TOKENS", "AI_CALLS_PER_HOUR", "LLM_ALLOWED_ENDPOINTS"] as const;
const saved = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));
let fake: FakeModel;

beforeEach(() => {
  process.env.SHARED_LLM_FREE_TOKENS = "100";
  delete process.env.AI_CALLS_PER_HOUR;
  delete process.env.LLM_ALLOWED_ENDPOINTS;
  fake = useFakeModel();
});
afterEach(() => {
  vi.useRealTimers();
  removeFakeModel();
  for (const name of ENV) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

type User = typeof schema.users.$inferSelect;

const Reply = z.object({ answer: z.string() });
const REQUEST: AiRequest = { action: "follow_up_mail" };

async function shared(values: Partial<typeof schema.llmSettings.$inferInsert> = {}) {
  await db.insert(schema.llmSettings).values({
    provider: "mistral",
    model: "shared",
    ...values,
    apiKey: encryptSecret(values.apiKey ?? "shared-secret"),
  });
}

async function own(user: User, values: Partial<typeof schema.llmSettings.$inferInsert> = {}) {
  await db.insert(schema.llmSettings).values({
    userId: user.id,
    provider: "mistral",
    model: "own-model",
    ...values,
    apiKey: encryptSecret(values.apiKey ?? "own-secret"),
  });
}

async function route(values: Partial<typeof schema.llmTaskRoutes.$inferInsert> = {}) {
  await db.insert(schema.llmTaskRoutes).values({
    task: "writing",
    provider: "mistral",
    model: "task-model",
    enabled: true,
    ...values,
    apiKey: values.apiKey ? encryptSecret(values.apiKey) : "",
  });
}

const ask = (user: User, request: Partial<AiRequest> = {}) =>
  askAi(ctxFor(user), { ...REQUEST, ...request, name: "ChatReply", schema: Reply, prompt: "Frage" });

const allowance = async (user: User) =>
  (await db.select().from(schema.aiAllowances).where(eq(schema.aiAllowances.userId, user.id)))[0];
const usage = (user?: User) =>
  user ? db.select().from(schema.aiUsage).where(eq(schema.aiUsage.userId, user.id)) : db.select().from(schema.aiUsage);

/** Like the old helper: what the weekly shared budget still allows. */
async function left(user: User) {
  const status = await aiStatus(ctxFor(user));
  return "left" in status ? status.left : undefined;
}

describe("who pays", () => {
  it("uses the shared model while free tokens last and charges input plus output, not requests", async () => {
    await shared();
    const user = await createUser();
    await db
      .insert(schema.aiAllowances)
      .values({ userId: user.id, sharedTokensPeriod: "2000-01-03", sharedCalls: 999 });
    fake.answer({ answer: "ok" }, { input: 20, output: 5 });
    expect(await ask(user)).toEqual({ answer: "ok" });
    expect(fake.calls[0]!.config).toEqual({
      provider: "mistral",
      model: "shared",
      apiKey: "shared-secret",
      apiBase: "",
    });
    expect(await left(user)).toBe(75);
    expect(await allowance(user)).toMatchObject({ sharedCalls: 1000, sharedTokens: 25, sharedLease: null });
    const [row] = await usage(user);
    expect(row).toMatchObject({
      task: "ChatReply",
      provider: "mistral",
      model: "shared",
      sharedKey: true,
      promptTokens: 20,
      completionTokens: 5,
      usageEstimated: false,
      action: "follow_up_mail",
      automatic: false,
      blocked: "",
      jobId: null,
    });
  });

  it("counts successes only and refuses once the week's tokens are used up", async () => {
    process.env.SHARED_LLM_FREE_TOKENS = "50";
    await shared();
    const user = await createUser();
    fake.fail(new Error("down"));
    await expect(ask(user)).rejects.toThrow("down");
    expect(await allowance(user)).toMatchObject({ sharedCalls: 0, sharedTokens: 0, sharedLease: null });
    expect(await usage(user)).toEqual([]);
    fake.answer({ answer: "1" }, { input: 20, output: 5 }).answer({ answer: "2" }, { input: 20, output: 5 });
    await ask(user);
    await ask(user);
    const refused = await ask(user).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(NoAiError);
    expect((refused as NoAiError).message).toMatch(
      /^Deine 50 kostenlosen KI-Tokens für diese Woche sind aufgebraucht\./,
    );
    expect((refused as NoAiError).reason).toBe("Kontingent aufgebraucht");
    expect(fake.calls).toHaveLength(3);
    expect(await left(user)).toBe(0);
    expect((await aiStatus(ctxFor(user))).available).toBe(false);
  });

  it("prefers the user's own key: their model, never metered, never routed, no fallback after a failure", async () => {
    process.env.SHARED_LLM_FREE_TOKENS = "0";
    await shared();
    await route({ apiKey: "route-secret" });
    const user = await createUser();
    await own(user);
    fake.fail(new Error("Provider failed"));
    await expect(ask(user)).rejects.toThrow("Provider failed");
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.config).toMatchObject({ model: "own-model", apiKey: "own-secret" });
    fake.answer({ answer: "ok" }, { input: 30, output: 10 });
    await ask(user);
    expect(await allowance(user)).toBeUndefined();
    expect(await usage(user)).toMatchObject([{ sharedKey: false, model: "own-model", promptTokens: 30 }]);
    expect(await aiStatus(ctxFor(user))).toEqual({ available: true, own: true });
  });

  it("lets staff and unlimited accounts use the shared key without a weekly limit, still recording usage", async () => {
    process.env.SHARED_LLM_FREE_TOKENS = "0";
    await shared();
    const staff = await createUser({ isStaff: true });
    const unlimited = await createUser();
    await db
      .insert(schema.aiAllowances)
      .values({ userId: unlimited.id, sharedTokensPeriod: "2026-01-05", unlimited: true });
    fake.respond(() => ({ answer: "ok" }));
    for (const user of [staff, unlimited]) {
      await ask(user);
      await ask(user);
      expect(await usage(user)).toHaveLength(2);
      expect((await usage(user))[0]!.sharedKey).toBe(true);
    }
    expect(await allowance(staff)).toBeUndefined();
    expect(await allowance(unlimited)).toMatchObject({ sharedTokens: 0, sharedCalls: 0 });
    expect(await aiStatus(ctxFor(staff))).toEqual({ available: true, own: false, admin: true, unlimited: true });
    expect(await aiStatus(ctxFor(unlimited))).toEqual({ available: true, own: false, admin: false, unlimited: true });
  });

  it("refuses without any configured model, records nothing, and says so in the status", async () => {
    const user = await createUser();
    const error = await ask(user).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(NoAiError);
    expect((error as NoAiError).message).toBe(NOT_CONFIGURED);
    expect(await usage()).toEqual([]);
    expect(fake.calls).toEqual([]);
    const status = await aiStatus(ctxFor(user));
    expect(status).toMatchObject({ available: false, own: false, left: 0, limit: 100 });
    // Unlimited does not make an unconfigured model available.
    const staff = await createUser({ isStaff: true });
    expect((await aiStatus(ctxFor(staff))).available).toBe(false);
  });

  it("counts the shared model from SHARED_LLM_* as configured while the stored row is empty", async () => {
    vi.stubEnv("SHARED_LLM_PROVIDER", "mistral");
    vi.stubEnv("SHARED_LLM_MODEL", "env-model");
    vi.stubEnv("SHARED_LLM_API_KEY", "env-secret");
    try {
      const user = await createUser();
      expect(await aiStatus(ctxFor(user))).toMatchObject({ available: true, own: false, left: 100, limit: 100 });
      expect((await aiStatus(ctxFor(user), "follow_up_mail")).available).toBe(true);
      fake.answer({ answer: "ok" });
      await ask(user);
      expect(fake.calls).toHaveLength(1);
      expect(await usage()).toMatchObject([{ provider: "mistral", model: "env-model", sharedKey: true }]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("checks a stored destination before every call (an allow-list entry removed later)", async () => {
    process.env.LLM_ALLOWED_ENDPOINTS = '{"ollama": ["http://ollama:11434"]}';
    await shared({ provider: "ollama", model: "llama", apiBase: "http://ollama:11434" });
    const user = await createUser();
    fake.answer({ answer: "ok" });
    await ask(user);
    delete process.env.LLM_ALLOWED_ENDPOINTS;
    const error = await ask(user).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(NoAiError);
    expect((error as Error).message).toBe(ENDPOINT_NOT_ALLOWED);
    expect(fake.calls).toHaveLength(1);
    expect(await allowance(user)).toMatchObject({ sharedLease: null });
  });
});

describe("task routes", () => {
  beforeEach(() => shared());

  it("inherits the shared key only for the same provider and base URL and records the route's model", async () => {
    await route();
    const user = await createUser();
    fake.answer({ answer: "Draft" }, { input: 10, output: 5 });
    await ask(user);
    expect(fake.calls[0]!.config).toMatchObject({ provider: "mistral", model: "task-model", apiKey: "shared-secret" });
    expect(await usage(user)).toMatchObject([{ model: "task-model", sharedKey: true }]);
    expect((await allowance(user))!.sharedTokens).toBe(15);
  });

  it("uses the shared model for disabled and unrelated routes", async () => {
    await route({ enabled: false });
    await route({ task: "interview" });
    const user = await createUser();
    fake.respond(() => ({ answer: "ok" }));
    await ask(user);
    await ask(user, { action: "workspace_chat" });
    expect(fake.calls.map((call) => call.config.model)).toEqual(["shared", "shared"]);
  });

  it("works with its own key while the shared model is not configured", async () => {
    await db.update(schema.llmSettings).set({ provider: "", model: "" });
    await route({ apiKey: "route-key" });
    const user = await createUser();
    expect((await aiStatus(ctxFor(user))).available).toBe(true);
    expect((await aiStatus(ctxFor(user), "follow_up_mail")).available).toBe(true);
    expect((await aiStatus(ctxFor(user), "digest")).available).toBe(false);
    fake.answer({ answer: "ok" });
    await ask(user);
    expect(fake.calls[0]!.config.apiKey).toBe("route-key");
  });

  it("needs its own key for another public provider and never hands it the shared secret", async () => {
    await route({ provider: "openai" });
    const user = await createUser();
    const error = await ask(user).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(NoAiError);
    expect((error as Error).message).toBe(ROUTE_KEY_REQUIRED);
    expect(fake.calls).toEqual([]);
    expect(await allowance(user)).toMatchObject({ sharedLease: null, sharedTokens: 0 });
    await db.update(schema.llmTaskRoutes).set({ apiKey: encryptSecret("route-secret") });
    fake.answer({ answer: "ok" });
    await ask(user);
    expect(fake.calls[0]!.config).toMatchObject({ provider: "openai", apiKey: "route-secret" });
  });

  it("never inherits the key for another endpoint; an approved keyless endpoint works", async () => {
    process.env.LLM_ALLOWED_ENDPOINTS = '{"openai": ["http://trusted-model:8000"]}';
    await route({ provider: "openai", apiBase: "http://trusted-model:8000" });
    const user = await createUser();
    fake.answer({ answer: "ok" });
    await ask(user);
    expect(fake.calls[0]!.config).toMatchObject({ apiKey: "", apiBase: "http://trusted-model:8000" });
    await db.update(schema.llmTaskRoutes).set({ apiBase: "http://attacker:8000" });
    await expect(ask(user)).rejects.toThrow(ENDPOINT_NOT_ALLOWED);
  });

  it("does not retry the shared model after the route failed, and still needs free tokens", async () => {
    await route();
    const user = await createUser();
    fake.fail(new Error("Provider failed"));
    await expect(ask(user)).rejects.toThrow("Provider failed");
    expect(fake.calls.map((call) => call.config.model)).toEqual(["task-model"]);
    await db.update(schema.aiAllowances).set({ sharedTokens: 100 });
    await expect(ask(user)).rejects.toBeInstanceOf(NoAiError);
    expect(fake.calls).toHaveLength(1);
  });
});

describe("budget, lease and charging", () => {
  beforeEach(() => shared());

  it("charges a provider's missing usage as an estimate", async () => {
    const user = await createUser();
    fake.answer({ answer: "ok" }, null);
    await ask(user);
    const [row] = await usage(user);
    expect(row!.usageEstimated).toBe(true);
    expect(row!.promptTokens + row!.completionTokens).toBeGreaterThan(100);
    expect((await allowance(user))!.sharedTokens).toBe(row!.promptTokens + row!.completionTokens);
    expect(await left(user)).toBe(0);
    await expect(ask(user)).rejects.toBeInstanceOf(NoAiError);
  });

  it("charges a multi-call operation once; the operation in flight may finish past the budget", async () => {
    const user = await createUser();
    fake.respond(() => ({ answer: "ok" }));
    const calls = fake.calls;
    await withAi(ctxFor(user), REQUEST, async (ai) => {
      await ai.generate({ name: "ChatReply", schema: Reply, prompt: "first" });
      return ai.generate({ name: "ChatReply", schema: Reply, prompt: "second" });
    });
    expect(calls).toHaveLength(2);
    expect(await usage(user)).toHaveLength(2);
    expect(await allowance(user)).toMatchObject({ sharedCalls: 1, sharedTokens: 30 });
    fake.respond(() => ({ answer: "ok" }));
    await withAi(ctxFor(user), REQUEST, async (ai) => {
      for (let i = 0; i < 6; i += 1) await ai.generate({ name: "ChatReply", schema: Reply, prompt: String(i) });
    });
    expect(await allowance(user)).toMatchObject({ sharedCalls: 2, sharedTokens: 120 });
    expect(await left(user)).toBe(0);
    await expect(ask(user)).rejects.toBeInstanceOf(NoAiError);
  });

  it("charges nothing for a failed provider call or an answer that does not fit the schema", async () => {
    const user = await createUser();
    fake.fail(new Error("provider failed")).raw('{"wrong":"schema"}', { input: 50, output: 10 });
    await expect(ask(user)).rejects.toThrow("provider failed");
    await expect(ask(user)).rejects.toThrow();
    expect(await usage()).toEqual([]);
    expect((await allowance(user))!.sharedTokens).toBe(0);
    fake.answer({ answer: "ok" }, { input: 5, output: 2 });
    await ask(user);
    expect((await allowance(user))!.sharedTokens).toBe(7);
  });

  it("admits one metered operation per account at a time and releases the lease when it ends", async () => {
    const user = await createUser();
    fake.respond(() => ({ answer: "ok" }));
    let second: unknown;
    await withAi(ctxFor(user), REQUEST, async (ai) => {
      second = await ask(user).catch((error: unknown) => error);
      return ai.generate({ name: "ChatReply", schema: Reply, prompt: "x" });
    });
    expect(second).toBeInstanceOf(NoAiError);
    expect((second as NoAiError).message).toBe(ANOTHER_RUNNING);
    expect((second as NoAiError).reason).toBe("Andere KI-Anfrage lief noch");
    expect(await allowance(user)).toMatchObject({ sharedLease: null, sharedLeaseUntil: null });
    await ask(user);
    expect((await usage(user)).map((row) => row.blocked).sort()).toEqual(["", "", "Andere KI-Anfrage lief noch"]);
  });

  it("reclaims an expired lease (a crashed worker) without the old operation cancelling the new one", async () => {
    const user = await createUser();
    fake.respond(() => ({ answer: "ok" }));
    let replacementLease: string | null | undefined;
    await withAi(ctxFor(user), REQUEST, async () => {
      await db
        .update(schema.aiAllowances)
        .set({ sharedLeaseUntil: new Date(Date.now() - 1000) })
        .where(eq(schema.aiAllowances.userId, user.id));
      // The replacement holds its lease while the abandoned operation ends.
      void withAi(ctxFor(user), REQUEST, async () => {
        replacementLease = (await allowance(user))!.sharedLease;
        await new Promise((resolve) => setTimeout(resolve, 200));
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
    }).catch(() => undefined);
    expect(replacementLease).toBeTruthy();
    expect((await allowance(user))!.sharedLease).toBe(replacementLease);
    await expect(ask(user)).rejects.toBeInstanceOf(NoAiError);
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect((await allowance(user))!.sharedLease).toBeNull();
  });

  it("records refusals once per action and reason per 10 minutes, with the job and the automatic flag", async () => {
    process.env.SHARED_LLM_FREE_TOKENS = "0";
    const user = await createUser();
    const job = await createJob(user);
    for (let i = 0; i < 3; i += 1)
      await expect(ask(user, { action: "digest", automatic: true, jobId: job.id })).rejects.toBeInstanceOf(NoAiError);
    await expect(ask(user, { action: "company_brief" })).rejects.toBeInstanceOf(NoAiError);
    expect(
      (await usage(user)).map((row) => [row.action, row.blocked, row.automatic, row.jobId, row.sharedKey]).sort(),
    ).toEqual([
      ["company_brief", "Kontingent aufgebraucht", false, null, false],
      ["digest", "Kontingent aufgebraucht", true, job.id, false],
    ]);
    await db.update(schema.aiUsage).set({ createdAt: sql`created_at - interval '11 minutes'` });
    await expect(ask(user, { action: "digest" })).rejects.toBeInstanceOf(NoAiError);
    expect((await usage(user)).filter((row) => row.action === "digest")).toHaveLength(2);
  });

  it("records the job and the automatic flag on the usage of a run", async () => {
    const user = await createUser();
    const job = await createJob(user);
    fake.answer({ answer: "ok" });
    await ask(user, { action: "digest", automatic: true, jobId: job.id });
    expect(await usage(user)).toMatchObject([{ action: "digest", automatic: true, jobId: job.id }]);
  });
});

describe("hourly limit", () => {
  beforeEach(() => shared());

  it("counts the user's calls of the last 60 minutes on any key, refused requests not included", async () => {
    process.env.AI_CALLS_PER_HOUR = "2";
    const user = await createUser();
    await own(user);
    const other = await createUser();
    fake.respond(() => ({ answer: "ok" }));
    await ask(user);
    await ask(user);
    await ask(other);
    const error = await ask(user).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(NoAiError);
    expect((error as NoAiError).message).toBe(HOURLY_LIMIT);
    expect((error as NoAiError).reason).toBe("Stundenlimit erreicht");
    await expect(ask(user)).rejects.toBeInstanceOf(NoAiError);
    expect((await usage(user)).filter((row) => row.blocked)).toHaveLength(1);
    // The status checks without counting a hit.
    expect(await aiStatus(ctxFor(user))).toEqual({ available: true, own: true });
    await db
      .update(schema.aiUsage)
      .set({ createdAt: sql`created_at - interval '61 minutes'` })
      .where(and(eq(schema.aiUsage.userId, user.id), eq(schema.aiUsage.blocked, "")));
    await ask(user);
  });

  it("applies to unlimited accounts too", async () => {
    process.env.AI_CALLS_PER_HOUR = "0";
    const staff = await createUser({ isStaff: true });
    await expect(ask(staff)).rejects.toThrow(HOURLY_LIMIT);
  });
});

describe("the week (Europe/Berlin)", () => {
  const THURSDAY = new Date("2026-10-22T12:00:00+02:00");
  const SUNDAY = new Date("2026-10-25T23:59:59+01:00");
  const MONDAY = new Date("2026-10-26T00:00:00+01:00");
  const at = (date: Date) => vi.setSystemTime(date);

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    at(THURSDAY);
    await shared();
  });

  it("anchors a new allowance in the current week without erasing a manual counter", async () => {
    const user = await createUser();
    await db
      .insert(schema.aiAllowances)
      .values({ userId: user.id, sharedTokensPeriod: "2026-10-19", sharedTokens: 60 });
    expect(await left(user)).toBe(40);
  });

  it("renews an exhausted allowance on Monday and keeps the request statistic", async () => {
    const user = await createUser();
    await db
      .insert(schema.aiAllowances)
      .values({ userId: user.id, sharedTokensPeriod: "2026-10-19", sharedTokens: 100, sharedCalls: 7 });
    at(SUNDAY);
    const error = (await ask(user).catch((thrown: unknown) => thrown)) as NoAiError;
    expect(error.message).toBe(
      "Deine 100 kostenlosen KI-Tokens für diese Woche sind aufgebraucht. Dein Kontingent erneuert sich am " +
        "26.10.2026 um 00:00. Trag unter Einstellungen deinen eigenen API-Key ein, dann geht es weiter.",
    );
    expect(await left(user)).toBe(0);
    at(MONDAY);
    const status = await aiStatus(ctxFor(user));
    expect(status).toEqual({
      available: true,
      own: false,
      left: 100,
      limit: 100,
      resetsAt: new Date("2026-11-02T00:00:00+01:00"),
    });
    fake.answer({ answer: "ok" }, { input: 30, output: 10 });
    await ask(user);
    expect(await allowance(user)).toMatchObject({ sharedTokens: 40, sharedCalls: 8, sharedTokensPeriod: "2026-10-26" });
  });

  it("charges an operation admitted on Sunday to the week it finishes in", async () => {
    const user = await createUser();
    await db
      .insert(schema.aiAllowances)
      .values({ userId: user.id, sharedTokensPeriod: "2026-10-19", sharedTokens: 90, sharedCalls: 7 });
    at(SUNDAY);
    fake.answer({ answer: "ok" }, { input: 30, output: 10 });
    await withAi(ctxFor(user), REQUEST, async (ai) => {
      // A second request while this one runs is refused, also after midnight.
      at(MONDAY);
      await expect(ask(user)).rejects.toBeInstanceOf(NoAiError);
      return ai.generate({ name: "ChatReply", schema: Reply, prompt: "x" });
    });
    expect(await allowance(user)).toMatchObject({ sharedTokens: 40, sharedCalls: 8, sharedTokensPeriod: "2026-10-26" });
    expect((await usage(user)).find((row) => !row.blocked)!.createdAt).toEqual(MONDAY);
    expect(await left(user)).toBe(60);
  });

  it("shows no reset for own keys, unlimited accounts or an unconfigured model", async () => {
    const user = await createUser();
    await own(user);
    expect(await aiStatus(ctxFor(user))).not.toHaveProperty("resetsAt");
    await db.delete(schema.llmSettings).where(eq(schema.llmSettings.userId, user.id));
    await db.insert(schema.aiAllowances).values({ userId: user.id, sharedTokensPeriod: "2026-10-19", unlimited: true });
    expect(await aiStatus(ctxFor(user))).not.toHaveProperty("resetsAt");
    await db.update(schema.llmSettings).set({ provider: "", model: "" });
    expect((await aiStatus(ctxFor(user))).available).toBe(false);
  });

  it("does not write when only the status is read", async () => {
    const user = await createUser();
    await aiStatus(ctxFor(user));
    expect(await allowance(user)).toBeUndefined();
  });
});

describe("usage this month", () => {
  it("counts this calendar month's requests that ran and merges kinds by label", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T12:00:00+01:00"));
    const user = await createUser();
    const other = await createUser();
    const row = (values: Partial<typeof schema.aiUsage.$inferInsert>) => ({
      userId: user.id,
      createdAt: new Date("2026-12-05T10:00:00+01:00"),
      ...values,
    });
    await db.insert(schema.aiUsage).values([
      row({ action: "digest", task: "Digest" }),
      row({ action: "digest", task: "Digest" }),
      row({ action: "", task: "Digest" }), // before `action` existed: same label
      row({ action: "profile_fit" }),
      row({ action: "profile_fit" }),
      row({ action: "company_brief" }),
      row({ action: "cover_letter" }),
      row({ action: "digest", blocked: "Kontingent aufgebraucht" }),
      row({ action: "digest", createdAt: new Date("2026-11-30T23:30:00+01:00") }), // last month in Berlin
      row({ action: "digest", createdAt: new Date("2026-11-30T23:30:00Z") }), // 1 December 00:30 in Berlin
      { userId: other.id, action: "digest", createdAt: new Date("2026-12-05T10:00:00+01:00") },
    ]);
    expect(await usageMonth(ctxFor(user))).toEqual({
      requests: 8,
      top: [
        { label: "Anzeige zusammenfassen", count: 4 },
        { label: "Profil-Abgleich", count: 2 },
        { label: "Anschreiben entwerfen", count: 1 },
      ],
    });
  });
});
