// Einstellungen → KI and the staff area's AI parts.
import type { Cookies } from "@sveltejs/kit";
import { eq, isNull, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "../src/lib/server/ai/crypto.ts";
import { removeFakeModel, useFakeModel, type FakeModel } from "../src/lib/server/ai/fake.ts";
import { ENDPOINT_NOT_ALLOWED } from "../src/lib/server/ai/providers.ts";
import { aiSettings, saveOwnModel, MODEL_REQUIRED, testOwnModel } from "../src/lib/server/ai/settings.ts";
import { ROUTE_KEY_REQUIRED } from "../src/lib/server/ai/config.ts";
import * as schema from "../src/lib/server/db/schema/index.ts";
import { NotFoundError, ValidationError } from "../src/lib/server/errors.ts";
import {
  aiConfiguration,
  deleteRoute,
  listUsage,
  ROUTE_EXISTS,
  saveRoute,
  saveSharedModel,
  SHARED_FROM_ENV,
  testSharedModel,
} from "../src/lib/server/features/admin/ai.ts";
import { load as layoutLoad } from "../src/routes/(app)/admin/+layout.server.ts";
import { actions as aiActions, load as aiLoad } from "../src/routes/(app)/admin/ai/+page.server.ts";
import { load as usageLoad } from "../src/routes/(app)/admin/usage/+page.server.ts";
import { actions as settingsActions, load as settingsLoad } from "../src/routes/(app)/settings/+page.server.ts";
import { createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

type User = typeof schema.users.$inferSelect;
let fake: FakeModel;
const savedEndpoints = process.env.LLM_ALLOWED_ENDPOINTS;

beforeEach(() => {
  fake = useFakeModel();
  delete process.env.LLM_ALLOWED_ENDPOINTS;
});
afterEach(() => {
  removeFakeModel();
  if (savedEndpoints === undefined) delete process.env.LLM_ALLOWED_ENDPOINTS;
  else process.env.LLM_ALLOWED_ENDPOINTS = savedEndpoints;
});

function fakeCookies(): Cookies {
  const jar = new Map<string, string>();
  return {
    get: (name: string) => jar.get(name),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
    serialize: () => "",
  } as unknown as Cookies;
}

function event(user: User | null, path: string, fields: Record<string, string> = {}) {
  const url = new URL(`http://app.test${path}`);
  return {
    request: new Request(url, { method: "POST", body: new URLSearchParams(fields) }),
    url,
    cookies: fakeCookies(),
    locals: { user: user ? ctxFor(user).user : null, session: null },
    setHeaders: () => {},
  };
}

async function fieldErrors(fn: () => Promise<unknown>): Promise<Record<string, string[]>> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof ValidationError) return error.fields;
    throw error;
  }
  throw new Error("expected a ValidationError");
}

const ownRow = async (user: User) =>
  (await db.select().from(schema.llmSettings).where(eq(schema.llmSettings.userId, user.id)))[0];
const sharedRow = async () => (await db.select().from(schema.llmSettings).where(isNull(schema.llmSettings.userId)))[0];

describe("own model (Einstellungen → KI)", () => {
  it("saves provider, model and key; empty keeps the key, clear_key deletes it; the key is encrypted at rest", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    await saveOwnModel(ctx, { provider: "mistral", model: "mistral-small-latest", api_key: "sk-1", api_base: "" });
    const raw = await ownRow(user);
    expect(raw).toMatchObject({ provider: "mistral", model: "mistral-small-latest" });
    expect(raw!.apiKey.startsWith("gAAAAA")).toBe(true);
    expect(raw!.apiKey).not.toContain("sk-1");
    const page = await aiSettings(ctx);
    expect(page.own).toEqual({
      enabled: true,
      hasKey: true,
      provider: "mistral",
      model: "mistral-small-latest",
      apiBase: "",
    });
    expect(JSON.stringify(page)).not.toContain("sk-1");

    await saveOwnModel(ctx, { provider: "mistral", model: "other", api_key: "", api_base: "" });
    fake.answer({ ok: true });
    await testOwnModel(ctx);
    expect(fake.calls[0]!.config).toMatchObject({ model: "other", apiKey: "sk-1" });
    await saveOwnModel(ctx, { provider: "mistral", model: "other", api_key: "", api_base: "", clear_key: "on" });
    expect((await ownRow(user))!.apiKey).toBe("");
    expect((await aiSettings(ctx)).own.hasKey).toBe(false);
  });

  it("refuses arbitrary destinations and implicit local providers", async () => {
    const ctx = ctxFor(await createUser());
    for (const [provider, api_base] of [
      ["openai", "http://127.0.0.1:8000"],
      ["openai", "http://169.254.169.254"],
      ["ollama", ""],
    ])
      expect(await fieldErrors(() => saveOwnModel(ctx, { provider, model: "m", api_key: "fake", api_base }))).toEqual({
        __all__: [ENDPOINT_NOT_ALLOWED],
      });
    expect(
      await fieldErrors(() => saveOwnModel(ctx, { provider: "openai", model: "m", api_base: "kein-url" })),
    ).toEqual({ api_base: ["Bitte eine gültige Adresse eingeben."] });
    expect(await ownRow(await createUser())).toBeUndefined();
    process.env.LLM_ALLOWED_ENDPOINTS = '{"ollama": ["http://ollama:11434"]}';
    await saveOwnModel(ctx, { provider: "ollama", model: "llama3", api_base: "http://ollama:11434" });
  });

  it("tests the connection without changing settings or recording usage, never echoing the error", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    expect(await fieldErrors(() => testOwnModel(ctx))).toEqual({ __all__: [MODEL_REQUIRED] });
    await saveOwnModel(ctx, { provider: "mistral", model: "m", api_key: "k" });
    fake.answer({ ok: true });
    const answer = await settingsActions.test(
      event(user, "/settings?/test", { op: "own", provider: "mistral", model: "draft" }) as never,
    );
    expect(answer).toMatchObject({ op: "test" });
    expect((answer as { notice: string }).notice).toMatch(/^mistral:draft hat in \d+,\d s korrekt geantwortet\.$/);
    expect(fake.calls[0]).toMatchObject({ name: "Ping", config: { provider: "mistral", model: "draft", apiKey: "k" } });
    fake.fail(new Error("401 Unauthorized secret-detail"));
    const failed = (await settingsActions.test(
      event(user, "/settings?/test", { op: "own", provider: "mistral", model: "draft" }) as never,
    )) as {
      status: number;
      data: { errors: Record<string, string[]> };
    };
    expect(failed.status).toBe(400);
    expect(failed.data.errors).toEqual({ __all__: ["Keine gültige Antwort von mistral:draft (Error)."] });
    expect(JSON.stringify(failed)).not.toContain("secret-detail");
    expect((await ownRow(user))!.model).toBe("m");
    expect(await db.select().from(schema.aiUsage)).toEqual([]);
  });

  it("saves through the page action, never sending the key back, also not after a failed save", async () => {
    const user = await createUser();
    const saved = await settingsActions.own(
      event(user, "/settings?/own", { op: "own", provider: "mistral", model: "m", api_key: "sk-secret" }) as never,
    );
    expect(saved).toEqual({ op: "own", notice: "Gespeichert" });
    const refused = (await settingsActions.own(
      event(user, "/settings?/own", {
        op: "own",
        provider: "openai",
        model: "m",
        api_key: "sk-new",
        api_base: "http://x",
      }) as never,
    )) as { status: number; data: { errors: object; values: Record<string, string> } };
    expect(refused.status).toBe(400);
    expect(refused.data.values).toMatchObject({ op: "own", provider: "openai" });
    expect(JSON.stringify(refused)).not.toContain("sk-new");
    const data = await settingsLoad({
      locals: { user: ctxFor(user).user, session: null },
      url: new URL("http://app.test/settings"),
    } as never);
    expect(data.ai.own).toMatchObject({ enabled: true, hasKey: true, model: "m" });
    expect(data.ai.status).toEqual({ available: true, own: true });
    expect(data.ai.month).toEqual({ requests: 0, top: [] });
    expect(data.ai.providers).toEqual(["openai", "anthropic", "gemini", "mistral", "openrouter", "ollama"]);
    expect(JSON.stringify(data)).not.toContain("sk-secret");
  });

  it("keeps the shared configuration out of the settings page", async () => {
    await db
      .insert(schema.llmSettings)
      .values({ provider: "mistral", model: "shared-m", apiKey: encryptSecret("shared") });
    const user = await createUser();
    const data = await settingsLoad({
      locals: { user: ctxFor(user).user, session: null },
      url: new URL("http://app.test/settings"),
    } as never);
    expect(JSON.stringify(data)).not.toContain("shared-m");
    expect(data.ai.status).toMatchObject({ available: true, own: false, left: 100_000, limit: 100_000 });
  });
});

describe("staff area: models", () => {
  async function superuser() {
    return createUser({ isStaff: true, isSuperuser: true });
  }

  it("is for superusers only: 404 for other staff, nothing in the navigation", async () => {
    const staff = await createUser({ isStaff: true });
    await expect(aiConfiguration(ctxFor(staff))).rejects.toBeInstanceOf(NotFoundError);
    for (const action of [aiActions.shared, aiActions.test, aiActions.route, aiActions.deleteRoute])
      await expect(action(event(staff, "/admin/ai?/x", { provider: "x", model: "y" }) as never)).rejects.toMatchObject({
        status: 404,
      });
    await expect(Promise.resolve().then(() => aiLoad(event(staff, "/admin/ai") as never))).rejects.toMatchObject({
      status: 404,
    });
    expect(await layoutLoad(event(staff, "/admin") as never)).toEqual({ canManageAi: false });
    expect(await layoutLoad(event(await superuser(), "/admin") as never)).toEqual({ canManageAi: true });
    expect(await db.select().from(schema.llmSettings)).toEqual([]);
  });

  it("edits the shared key write-only: empty keeps it, clear deletes it, the destination is checked", async () => {
    const admin = await superuser();
    const ctx = ctxFor(admin);
    expect((await aiConfiguration(ctx)).shared).toEqual({
      provider: "",
      model: "",
      apiBase: "",
      hasKey: false,
      enabled: false,
    });
    await saveSharedModel(ctx, { provider: "mistral", model: "shared-m", api_key: "shared-secret-value" });
    await saveSharedModel(ctx, { provider: "mistral", model: "new-m", api_key: "" });
    expect((await aiConfiguration(ctx)).shared).toMatchObject({ model: "new-m", hasKey: true });
    expect(JSON.stringify(await aiConfiguration(ctx))).not.toContain("shared-secret-value");
    const row = await sharedRow();
    expect(row!.apiKey.startsWith("gAAAAA")).toBe(true);
    expect(
      await fieldErrors(() => saveSharedModel(ctx, { provider: "openai", model: "m", api_base: "http://x" })),
    ).toEqual({
      __all__: [ENDPOINT_NOT_ALLOWED],
    });
    await saveSharedModel(ctx, { provider: "mistral", model: "new-m", clear_key: "on" });
    expect((await sharedRow())!.apiKey).toBe("");
    // An own key of the admin stays out.
    await saveOwnModel(ctx, { provider: "mistral", model: "own", api_key: "own-secret" });
    expect(JSON.stringify(await aiConfiguration(ctx))).not.toContain("own");
  });

  it("takes the shared model from SHARED_LLM_* when set, read-only here", async () => {
    const admin = await superuser();
    const ctx = ctxFor(admin);
    await saveSharedModel(ctx, { provider: "mistral", model: "stored-m", api_key: "stored-secret" });
    vi.stubEnv("SHARED_LLM_PROVIDER", "anthropic");
    vi.stubEnv("SHARED_LLM_MODEL", "env-m");
    vi.stubEnv("SHARED_LLM_API_KEY", "env-secret-value");
    try {
      const view = await aiConfiguration(ctx);
      expect(view.sharedFromEnv).toBe(true);
      expect(view.shared).toEqual({ provider: "anthropic", model: "env-m", apiBase: "", hasKey: true, enabled: true });
      expect(JSON.stringify(view)).not.toContain("env-secret-value");
      expect(await fieldErrors(() => saveSharedModel(ctx, { provider: "mistral", model: "x" }))).toEqual({
        __all__: [SHARED_FROM_ENV],
      });
      expect((await sharedRow())!.model).toBe("stored-m");
      fake.answer({ ok: true });
      await testSharedModel(ctx);
      expect(fake.calls.at(-1)!.config).toMatchObject({
        provider: "anthropic",
        model: "env-m",
        apiKey: "env-secret-value",
      });
      vi.stubEnv("SHARED_LLM_MODEL", "");
      await expect(aiConfiguration(ctx)).rejects.toThrow("must be set together");
    } finally {
      vi.unstubAllEnvs();
    }
    expect((await aiConfiguration(ctx)).shared.model).toBe("stored-m");
  });

  it("tests the shared connection and reports the result as a notice", async () => {
    const admin = await superuser();
    const ctx = ctxFor(admin);
    expect(await fieldErrors(() => testSharedModel(ctx))).toEqual({ __all__: [MODEL_REQUIRED] });
    await saveSharedModel(ctx, { provider: "mistral", model: "m", api_key: "k" });
    fake.answer({ ok: true });
    expect(await testSharedModel(ctx)).toMatch(/^mistral:m hat in \d+,\d s korrekt geantwortet\.$/);
    fake.fail(new Error("Unauthorized"));
    expect(await fieldErrors(() => testSharedModel(ctx))).toEqual({
      __all__: ["Keine gültige Antwort von mistral:m (Error)."],
    });
    const answered = event(admin, "/admin/ai?/test", {
      op: "shared",
      provider: "openrouter",
      model: "claude-haiku-5-5",
      api_key: "draft-key",
    });
    fake.answer({ ok: true });
    await expect(aiActions.test(answered as never)).resolves.toMatchObject({
      notice: expect.stringContaining("openrouter:anthropic/claude-haiku-5.5"),
    });
    expect(fake.calls.at(-1)?.config).toMatchObject({ model: "anthropic/claude-haiku-5.5", apiKey: "draft-key" });
    expect((await sharedRow())!.model).toBe("m");
    const route = event(admin, "/admin/ai?/test", { op: "route-new", provider: "mistral", model: "route-model" });
    fake.answer({ ok: true });
    await expect(aiActions.test(route as never)).resolves.toMatchObject({
      notice: expect.stringContaining("mistral:route-model"),
    });
    expect(fake.calls.at(-1)?.config).toMatchObject({ model: "route-model", apiKey: "k" });
    expect((await aiConfiguration(ctx)).routes).toHaveLength(0);
    expect(await db.select().from(schema.aiUsage)).toEqual([]);
  });

  it("creates, changes and deletes task routes; one per task group; keys write-only", async () => {
    const admin = await superuser();
    const ctx = ctxFor(admin);
    await saveRoute(ctx, { task: "writing", provider: "mistral", model: "m", api_key: "stored-secret" });
    const [route] = (await aiConfiguration(ctx)).routes;
    expect(route).toMatchObject({ task: "writing", enabled: false, provider: "mistral", model: "m", hasKey: true });
    expect(JSON.stringify(await aiConfiguration(ctx))).not.toContain("stored-secret");
    const raw = await db.select({ key: schema.llmTaskRoutes.apiKey }).from(schema.llmTaskRoutes);
    expect(raw[0]!.key.startsWith("gAAAAA")).toBe(true);

    await saveRoute(ctx, { id: String(route!.id), task: "writing", provider: "mistral", model: "new-model" });
    expect((await aiConfiguration(ctx)).routes[0]).toMatchObject({ model: "new-model", hasKey: true });
    await saveRoute(ctx, { id: String(route!.id), task: "writing", provider: "mistral", model: "m", clear_key: "on" });
    expect((await aiConfiguration(ctx)).routes[0]!.hasKey).toBe(false);

    const leaked = await fieldErrors(() =>
      saveRoute(ctx, {
        task: "summary",
        provider: "mistral",
        model: "m",
        api_key: "private-secret",
        api_base: "http://attacker",
      }),
    );
    expect(leaked).toEqual({ __all__: [ENDPOINT_NOT_ALLOWED] });
    expect(JSON.stringify(leaked)).not.toContain("private-secret");
    expect(await fieldErrors(() => saveRoute(ctx, { task: "writing", provider: "mistral", model: "m" }))).toEqual({
      task: [ROUTE_EXISTS],
    });
    expect(await fieldErrors(() => saveRoute(ctx, { task: "premium", provider: "", model: "" }))).toMatchObject({
      task: ["Bitte eine gültige Auswahl treffen. Dies ist keine gültige Auswahl."],
      provider: ["Dieses Feld ist zwingend erforderlich."],
      model: ["Dieses Feld ist zwingend erforderlich."],
    });
    await expect(
      saveRoute(ctx, { id: "999999", task: "summary", provider: "mistral", model: "m" }),
    ).rejects.toBeInstanceOf(NotFoundError);

    await deleteRoute(ctx, { id: String(route!.id) });
    expect((await aiConfiguration(ctx)).routes).toEqual([]);
    await expect(deleteRoute(ctx, { id: String(route!.id) })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("refuses an enabled route that could not run: a public provider needs a key unless the shared one matches", async () => {
    const ctx = ctxFor(await superuser());
    await saveSharedModel(ctx, { provider: "mistral", model: "shared", api_key: "shared-secret" });
    expect(
      await fieldErrors(() => saveRoute(ctx, { task: "writing", enabled: "on", provider: "openai", model: "m" })),
    ).toEqual({
      __all__: [ROUTE_KEY_REQUIRED],
    });
    await saveRoute(ctx, { task: "writing", enabled: "on", provider: "mistral", model: "task-model" });
    await saveRoute(ctx, { task: "interview", enabled: "on", provider: "openai", model: "m", api_key: "k" });
    await saveRoute(ctx, { task: "summary", provider: "openai", model: "m" }); // inactive: configuration only
    expect((await aiConfiguration(ctx)).routes.map((route) => [route.task, route.enabled])).toEqual([
      ["interview", true],
      ["summary", false],
      ["writing", true],
    ]);
  });

  it("answers a failed route save on its form, without the key", async () => {
    const admin = await superuser();
    const failed = (await aiActions.route(
      event(admin, "/admin/ai?/route", {
        op: "route-new",
        task: "writing",
        provider: "openai",
        model: "m",
        api_key: "sk-x",
        api_base: "http://evil",
      }) as never,
    )) as { status: number; data: { errors: object; values: Record<string, string> } };
    expect(failed.status).toBe(400);
    expect(failed.data.values).toMatchObject({ op: "route-new", task: "writing" });
    expect(JSON.stringify(failed)).not.toContain("sk-x");
  });
});

describe("staff area: usage list", () => {
  async function rows() {
    const user = await createUser({ email: "anna@example.com" });
    const other = await createUser({ email: "ben@example.com" });
    const at = (iso: string) => new Date(iso);
    await db.insert(schema.aiUsage).values([
      {
        userId: user.id,
        createdAt: at("2026-10-22T10:00:00Z"),
        action: "digest",
        task: "Digest",
        provider: "mistral",
        model: "shared",
        sharedKey: true,
        promptTokens: 100,
        completionTokens: 20,
      },
      {
        userId: user.id,
        createdAt: at("2026-11-02T10:00:00Z"),
        action: "profile_fit",
        provider: "openai",
        model: "own",
        promptTokens: 5,
        completionTokens: 5,
        usageEstimated: true,
      },
      {
        userId: user.id,
        createdAt: at("2026-11-03T10:00:00Z"),
        action: "digest",
        blocked: "Kontingent aufgebraucht",
        automatic: true,
      },
      {
        userId: other.id,
        createdAt: at("2026-11-04T10:00:00Z"),
        action: "",
        task: "JobList",
        provider: "mistral",
        model: "shared",
        sharedKey: true,
      },
    ]);
    return { user, other };
  }

  it("lists every request newest first for staff and filters like the old admin", async () => {
    const staff = await createUser({ isStaff: true });
    const { user, other } = await rows();
    const ctx = ctxFor(staff);
    const all = await listUsage(ctx, {});
    expect(all.total).toBe(4);
    expect(all.rows.map((row) => [row.user, row.action, row.task])).toEqual([
      ["ben@example.com", "", "JobList"],
      ["anna@example.com", "digest", ""],
      ["anna@example.com", "profile_fit", ""],
      ["anna@example.com", "digest", "Digest"],
    ]);
    expect(all.choices).toEqual({
      actions: ["digest", "profile_fit"],
      providers: ["mistral", "openai"],
      models: ["own", "shared"],
    });
    const count = async (query: Record<string, string>) => (await listUsage(ctx, query)).total;
    expect(await count({ user: String(user.id) })).toBe(3);
    expect(await count({ user: String(other.id) })).toBe(1);
    expect(await count({ shared_key: "1" })).toBe(2);
    expect(await count({ automatic: "1" })).toBe(1);
    expect(await count({ estimated: "1" })).toBe(1);
    expect(await count({ blocked: "1" })).toBe(1);
    expect(await count({ blocked: "0" })).toBe(3);
    expect(await count({ action: "digest" })).toBe(2);
    expect(await count({ action: "" })).toBe(4); // "Alle"
    expect(await count({ provider: "openai" })).toBe(1);
    expect(await count({ model: "shared" })).toBe(2);
    expect(await count({ date: "2026-11" })).toBe(3);
    expect(await count({ date: "2026-11-03" })).toBe(1);
    expect(await count({ date: "2026" })).toBe(4);
    expect(await count({ q: "BEN" })).toBe(1);
    expect(await count({ shared_key: "vielleicht", date: "gestern" })).toBe(4);
  });

  it("is staff only", async () => {
    const user = await createUser();
    await expect(listUsage(ctxFor(user), {})).rejects.toBeInstanceOf(NotFoundError);
    await expect(Promise.resolve().then(() => usageLoad(event(user, "/admin/usage") as never))).rejects.toMatchObject({
      status: 404,
    });
    const staff = await createUser({ isStaff: true });
    const data = await usageLoad({
      locals: { user: ctxFor(staff).user },
      url: new URL("http://app.test/admin/usage?user=1"),
    } as never);
    expect(data.usage.query.user).toBe(1);
  });

  it("shows the same tokens the user list counts", async () => {
    const staff = await createUser({ isStaff: true });
    await rows();
    const [{ total }] = (
      await db.execute<{ total: string }>(sql`select sum(prompt_tokens + completion_tokens) as total from ai_usage`)
    ).rows as [{ total: string }];
    const listed = (await listUsage(ctxFor(staff), {})).rows.reduce(
      (sum, row) => sum + row.promptTokens + row.completionTokens,
      0,
    );
    expect(listed).toBe(Number(total));
  });
});
