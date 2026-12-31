// The staff area's AI parts: the shared model with its write-only key and the connection test, the
// task routes, and the read-only usage list. Model configuration needs superuser rights (like the allowance actions);
// the usage list is for all staff. Users' own keys never appear here.
import { and, asc, count, desc, eq, ilike, isNull, ne, sql, type SQL } from "drizzle-orm";
import { modelSettings, routeId, taskRoute, usageQuery } from "../../../schemas/ai.ts";
import { PAGE_SIZE } from "../../../schemas/admin.ts";
import { berlinMidnight } from "../../ai/budget.ts";
import {
  ConfigError,
  isEnabled,
  nextKey,
  routeConfig,
  settingsConfig,
  sharedFromEnv,
  sharedSettings,
} from "../../ai/config.ts";
import { endpointProblem, PROVIDER_SUGGESTIONS } from "../../ai/providers.ts";
import { connectionTest, testTarget } from "../../ai/settings.ts";
import type { Ctx } from "../../context.ts";
import { aiUsage, llmSettings, llmTaskRoutes, users } from "../../db/schema/index.ts";
import { NotFoundError, parse, ValidationError } from "../../errors.ts";
import type { Flash } from "../../http/flash.ts";
import { requireStaff, requireSuperuser } from "./staff.ts";

export const ROUTE_EXISTS = "KI-Aufgabenmodell mit diesem Wert für das Feld Aufgabe existiert bereits.";
export const SHARED_FROM_ENV =
  "Das gemeinsame Modell ist über Umgebungsvariablen gesetzt (SHARED_LLM_*) und lässt sich hier nicht ändern.";

const configView = (row: { provider: string; model: string; apiBase: string; apiKey: string }) => ({
  provider: row.provider,
  model: row.model,
  apiBase: row.apiBase,
  hasKey: Boolean(row.apiKey),
  enabled: isEnabled(row),
});

/** The shared model and every task route, keys only as "stored or not". */
export async function aiConfiguration(ctx: Ctx) {
  requireStaff(ctx);
  await requireSuperuser(ctx);
  const [shared, routes] = await Promise.all([
    sharedSettings(ctx.db),
    ctx.db.select().from(llmTaskRoutes).orderBy(asc(llmTaskRoutes.task)),
  ]);
  return {
    shared: configView(shared),
    sharedFromEnv: sharedFromEnv(),
    routes: routes.map((route) => ({ ...configView(route), id: route.id, task: route.task, enabled: route.enabled })),
    providers: PROVIDER_SUGGESTIONS,
  };
}

/** Saves the shared model. */
export async function saveSharedModel(ctx: Ctx, input: unknown): Promise<{ notices: Flash[] }> {
  requireStaff(ctx);
  await requireSuperuser(ctx);
  if (sharedFromEnv()) throw ValidationError.of("__all__", SHARED_FROM_ENV);
  const values = parse(modelSettings, input);
  const problem = endpointProblem(values.provider, values.api_base);
  if (problem) throw ValidationError.of("__all__", problem);
  const shared = await sharedSettings(ctx.db);
  await ctx.db
    .update(llmSettings)
    .set({
      provider: values.provider,
      model: values.model,
      apiBase: values.api_base,
      apiKey: nextKey(shared.apiKey, values.api_key, values.clear_key),
    })
    .where(isNull(llmSettings.userId));
  console.info(`admin: user ${ctx.user.id} changed the shared AI model`);
  return { notices: [{ text: "Gemeinsamer Schlüssel gespeichert.", kind: "success" }] };
}

/** Test the environment model as configured, or the editable shared draft. */
export async function testSharedModel(ctx: Ctx, input?: unknown): Promise<string> {
  requireStaff(ctx);
  await requireSuperuser(ctx);
  const shared = await sharedSettings(ctx.db);
  const target = testTarget(shared, sharedFromEnv() ? undefined : input);
  return connectionTest(() => settingsConfig(target));
}

/** Task overrides can use a different model. Resolve the shared key exactly as a worker would. */
export async function testRoute(ctx: Ctx, input: Record<string, unknown>): Promise<string> {
  requireStaff(ctx);
  await requireSuperuser(ctx);
  const id = input.id ? parse(routeId, input).id : null;
  const [stored] = id ? await ctx.db.select().from(llmTaskRoutes).where(eq(llmTaskRoutes.id, id)) : [];
  if (id && !stored) throw new NotFoundError();
  const target = testTarget(stored, input);
  const shared = await sharedSettings(ctx.db);
  return connectionTest(() => routeConfig(target, shared));
}

/**
 * Creates (no `id`) or changes a task route. The destination must be allow-listed; an enabled
 * route must be usable as saved, so a public provider without its own key needs the shared one under the same
 * provider and base URL. One route per task group.
 */
export async function saveRoute(ctx: Ctx, input: unknown): Promise<{ notices: Flash[] }> {
  requireStaff(ctx);
  await requireSuperuser(ctx);
  const raw = (input ?? {}) as Record<string, unknown>;
  const id = raw.id === undefined || raw.id === "" ? null : parse(routeId, raw).id;
  const values = parse(taskRoute, input);
  const problem = endpointProblem(values.provider, values.api_base);
  if (problem) throw ValidationError.of("__all__", problem);
  const [existing] = id ? await ctx.db.select().from(llmTaskRoutes).where(eq(llmTaskRoutes.id, id)) : [];
  if (id && !existing) throw new NotFoundError();
  const [clash] = await ctx.db
    .select({ id: llmTaskRoutes.id })
    .from(llmTaskRoutes)
    .where(and(eq(llmTaskRoutes.task, values.task), id ? ne(llmTaskRoutes.id, id) : undefined));
  if (clash) throw ValidationError.of("task", ROUTE_EXISTS);
  const row = {
    task: values.task,
    enabled: values.enabled,
    provider: values.provider,
    model: values.model,
    apiBase: values.api_base,
    apiKey: nextKey(existing?.apiKey ?? "", values.api_key, values.clear_key),
  };
  if (row.enabled) {
    try {
      routeConfig(row, await sharedSettings(ctx.db));
    } catch (error) {
      if (error instanceof ConfigError) throw ValidationError.of("__all__", error.message);
      throw error;
    }
  }
  if (existing) await ctx.db.update(llmTaskRoutes).set(row).where(eq(llmTaskRoutes.id, existing.id));
  else await ctx.db.insert(llmTaskRoutes).values(row);
  console.info(`admin: user ${ctx.user.id} saved the AI route for ${row.task}`);
  return { notices: [{ text: "KI-Aufgabenmodell gespeichert.", kind: "success" }] };
}

export async function deleteRoute(ctx: Ctx, input: unknown): Promise<{ notices: Flash[] }> {
  requireStaff(ctx);
  await requireSuperuser(ctx);
  const { id } = parse(routeId, input);
  const gone = await ctx.db
    .delete(llmTaskRoutes)
    .where(eq(llmTaskRoutes.id, id))
    .returning({ task: llmTaskRoutes.task });
  if (!gone.length) throw new NotFoundError();
  console.info(`admin: user ${ctx.user.id} deleted the AI route for ${gone[0]!.task}`);
  return { notices: [{ text: "KI-Aufgabenmodell gelöscht.", kind: "success" }] };
}

/** The day range of a date-hierarchy value: a year, a month or a day, in Berlin time. */
function dateRange(value: string): [Date, Date] {
  const [year, month, day] = value.split("-").map(Number) as [number, number?, number?];
  const start = new Date(Date.UTC(year, (month ?? 1) - 1, day ?? 1));
  const end = new Date(start);
  if (day) end.setUTCDate(end.getUTCDate() + 1);
  else if (month) end.setUTCMonth(end.getUTCMonth() + 1);
  else end.setUTCFullYear(end.getUTCFullYear() + 1);
  const iso = (date: Date) => date.toISOString().slice(0, 10);
  return [berlinMidnight(iso(start)), berlinMidnight(iso(end))];
}

const flag = (column: Parameters<typeof eq>[0], value: "1" | "0" | undefined) =>
  value === undefined ? undefined : eq(column, value === "1");

/**
 * Every AI request, newest first, read-only: filters by user, key, automatic, estimated,
 * refused, action, provider, model and date; search by the user's e-mail.
 */
export async function listUsage(ctx: Ctx, input: unknown) {
  requireStaff(ctx);
  const query = usageQuery.parse(input);
  const conditions: (SQL | undefined)[] = [
    query.user ? eq(aiUsage.userId, query.user) : undefined,
    flag(aiUsage.sharedKey, query.shared_key),
    flag(aiUsage.automatic, query.automatic),
    flag(aiUsage.usageEstimated, query.estimated),
    query.blocked === undefined ? undefined : query.blocked === "1" ? ne(aiUsage.blocked, "") : eq(aiUsage.blocked, ""),
    query.action === undefined ? undefined : eq(aiUsage.action, query.action),
    query.provider === undefined ? undefined : eq(aiUsage.provider, query.provider),
    query.model === undefined ? undefined : eq(aiUsage.model, query.model),
    ...(query.q
      ? query.q.split(/\s+/).map((word) => ilike(users.email, `%${word.replace(/[\\%_]/g, (char) => `\\${char}`)}%`))
      : []),
  ];
  if (query.date) {
    const [from, to] = dateRange(query.date);
    conditions.push(sql`${aiUsage.createdAt} >= ${from} and ${aiUsage.createdAt} < ${to}`);
  }
  const where = and(...conditions);
  const [{ total } = { total: 0 }] = await ctx.db
    .select({ total: count() })
    .from(aiUsage)
    .innerJoin(users, eq(users.id, aiUsage.userId))
    .where(where);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(query.page, pages);
  const [rows, actions, providers, models] = await Promise.all([
    ctx.db
      .select({
        id: aiUsage.id,
        createdAt: aiUsage.createdAt,
        userId: aiUsage.userId,
        user: users.email,
        task: aiUsage.task,
        action: aiUsage.action,
        automatic: aiUsage.automatic,
        blocked: aiUsage.blocked,
        provider: aiUsage.provider,
        model: aiUsage.model,
        sharedKey: aiUsage.sharedKey,
        promptTokens: aiUsage.promptTokens,
        completionTokens: aiUsage.completionTokens,
        usageEstimated: aiUsage.usageEstimated,
        jobId: aiUsage.jobId,
      })
      .from(aiUsage)
      .innerJoin(users, eq(users.id, aiUsage.userId))
      .where(where)
      .orderBy(desc(aiUsage.createdAt), desc(aiUsage.id))
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
    distinct(ctx, aiUsage.action),
    distinct(ctx, aiUsage.provider),
    distinct(ctx, aiUsage.model),
  ]);
  return { rows, total, page, pages, query, choices: { actions, providers, models } };
}

/** The non-empty values a column holds, for the filter lists. */
async function distinct(ctx: Ctx, column: typeof aiUsage.action | typeof aiUsage.provider | typeof aiUsage.model) {
  const rows = await ctx.db
    .selectDistinct({ value: column })
    .from(aiUsage)
    .where(ne(column, ""))
    .orderBy(asc(column))
    .limit(200);
  return rows.map((row) => row.value);
}
