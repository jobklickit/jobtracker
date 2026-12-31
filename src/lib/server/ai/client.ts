/**
 * The one door to language models. Every AI task goes
 * through `askAi` (one call) or `withAi` (several calls that count as one operation). They decide whose key pays,
 * enforce the limits, call the model, and record usage; a task file only brings its prompt and its Zod schema.
 *
 * ```ts
 * // src/lib/server/ai/tasks/digest.ts
 * import { z } from "zod";
 * import type { Ctx } from "../../context.ts";
 * import { askAi } from "../client.ts";
 *
 * export const Digest = z.object({ role: z.string(), key_passages: z.array(z.string()) });
 *
 * export function digest(ctx: Ctx, job: { id: number; title: string; text: string }, automatic = false) {
 *   const prompt = DIGEST_PROMPT.replace("{title}", job.title).replace("{text}", job.text);
 *   return askAi(ctx, { action: "digest", automatic, jobId: job.id, name: "Digest", schema: Digest, prompt });
 * }
 * ```
 *
 * Several calls as one operation (one lease, charged once when `run` succeeds):
 *
 * ```ts
 * await withAi(ctx, { action: "rank_titles", automatic: true }, async (ai) => {
 *   const first = await ai.generate({ name: "TitleFits", schema: TitleFits, prompt: one });
 *   return [...first.items, ...(await ai.generate({ name: "TitleFits", schema: TitleFits, prompt: two })).items];
 * });
 * ```
 *
 * What happens, in order (each refusal throws `NoAiError` with the German message to show as it is):
 * 1. Hourly limit, every user and key: at most AI_CALLS_PER_HOUR usage rows in the last 60 minutes.
 * 2. The user's own model (provider and model set) → their key, never metered, never routed.
 * 3. Else the staff route of the action's task group if enabled, else the shared model; neither configured → refused.
 * 4. Staff and users with an unlimited allowance use it without a weekly limit.
 * 5. Everyone else: SHARED_LLM_FREE_TOKENS input + output tokens per week (Monday 00:00 Berlin), and a lease so only
 *    one metered operation per account runs at a time (10 minutes; a crashed worker's lease expires).
 * Then `run` is called. On success one usage row per call is written and the tokens are charged, in one transaction;
 * on failure nothing is recorded and the lease is released. Refusals by a limit are recorded as usage rows with
 * `blocked` set, at most once per action and reason per 10 minutes.
 *
 * Calls have one attempt (`maxRetries: 0`) and a 120 s timeout. Provider, timeout and schema errors propagate
 * unchanged; only `NoAiError` carries a user message (also for a stored configuration that may no longer be used:
 * a base URL taken off the allow-list, a route without its key).
 * Schemas: OpenAI's strict structured output needs every property required; use `.nullable()`, not `.optional()`.
 * Tests program answers with `useFakeModel()` from ./fake.ts; nothing reaches a provider in tests.
 */
import { randomUUID } from "node:crypto";
import { and, count, eq, gt, isNull, lt, lte, or, sql } from "drizzle-orm";
import type { z } from "zod";
import type { Ctx } from "../context.ts";
import { aiAllowances, aiUsage, llmSettings, llmTaskRoutes } from "../db/schema/index.ts";
import { env } from "../env.ts";
import { ACTION_GROUPS, type AiAction, type TaskGroup } from "./actions.ts";
import { resetsAt, weekStart } from "./budget.ts";
import {
  ConfigError,
  enabledRoute,
  isEnabled,
  ownSettings,
  routeConfig,
  settingsConfig,
  sharedFromEnv,
  sharedSettings,
} from "./config.ts";
import { structuredCall, type CallUsage, type ModelConfig, type StructuredCall } from "./providers.ts";

export type { AiAction } from "./actions.ts";
export type { StructuredCall } from "./providers.ts";

/** No AI for this user right now. `message` is German and shown as it is; `reason` is set when a limit refused it. */
export class NoAiError extends Error {
  constructor(
    message: string,
    readonly reason: BlockedReason | "" = "",
  ) {
    super(message);
    this.name = "NoAiError";
  }
}

/** Why a limit refused a request, as recorded on the usage row (`blocked`). */
export type BlockedReason = "Stundenlimit erreicht" | "Kontingent aufgebraucht" | "Andere KI-Anfrage lief noch";

export const NOT_CONFIGURED = "Für KI-Funktionen trag unter Einstellungen deinen eigenen API-Key ein.";
export const HOURLY_LIMIT = "Sehr viele KI-Anfragen in kurzer Zeit. Versuch es in einer Stunde noch einmal.";
export const ANOTHER_RUNNING =
  "Eine KI-Anfrage läuft bereits oder dein Kontingent ist aufgebraucht. Bitte versuch es gleich erneut.";

const LEASE_MS = 10 * 60 * 1000;
const BLOCKED_REPEAT_MS = 10 * 60 * 1000;

/** What a request is about, recorded on its usage rows. */
export interface AiRequest {
  /** The task function's name: picks the task group's route and the usage label. */
  action: AiAction;
  /** Ran without a click (worker sweep, extension scan). A queued user request run by the worker is not automatic. */
  automatic?: boolean;
  /** The job the request is about, for the usage history. */
  jobId?: number | null;
}

/** The model an operation runs on. `generate` is one structured call, recorded and charged with the operation. */
export interface Ai {
  generate<S extends z.ZodType>(call: StructuredCall<S>): Promise<z.output<S>>;
  readonly provider: string;
  readonly model: string;
  /** Paid by the operator (shared model or route), else the user's own key. */
  readonly sharedKey: boolean;
}

/** Can the user use AI now, and on whose key. The allowance fields only with a weekly limit. */
export type AiStatus =
  | { available: boolean; own: true }
  | { available: boolean; own: false; admin: boolean; unlimited: true }
  | { available: boolean; own: false; left: number; limit: number; resetsAt: Date };

type Selected = { kind: "own" | "shared"; row: typeof llmSettings.$inferSelect } | { kind: "route"; row: Route };
type Route = NonNullable<Awaited<ReturnType<typeof enabledRoute>>>;

/** "100.000": thousands with dots, as the old message wrote them. */
const thousands = (value: number) => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ".");

const renewal = new Intl.DateTimeFormat("de-DE", {
  timeZone: "Europe/Berlin",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});

function quotaMessage(period: string): string {
  // Always Monday 00:00 Berlin time, so the time part is fixed.
  const day = renewal.format(resetsAt(period));
  return (
    `Deine ${thousands(env.sharedFreeTokens)} kostenlosen KI-Tokens für diese Woche sind aufgebraucht. ` +
    `Dein Kontingent erneuert sich am ${day} um 00:00. ` +
    "Trag unter Einstellungen deinen eigenen API-Key ein, dann geht es weiter."
  );
}

/** Records a refusal (once per action and reason per 10 minutes: workers retry often) and returns its error. */
async function refuse(ctx: Ctx, request: AiRequest, reason: BlockedReason, message: string, now: Date) {
  const since = new Date(now.getTime() - BLOCKED_REPEAT_MS);
  await ctx.db.execute(sql`
    insert into ${aiUsage} (user_id, created_at, action, blocked, automatic, shared_key, job_id)
    select ${ctx.user.id}, ${now}, ${request.action}, ${reason}, ${request.automatic ?? false}, false,
      ${request.jobId ?? null}
    where not exists (
      select 1 from ${aiUsage} where ${aiUsage.userId} = ${ctx.user.id} and ${aiUsage.action} = ${request.action}
        and ${aiUsage.blocked} = ${reason} and ${aiUsage.createdAt} >= ${since})`);
  console.warn(`ai ${request.action} for user ${ctx.user.id} not run: ${reason}`);
  return new NoAiError(message, reason);
}

/** Usage rows of the last hour that reached a model. */
async function callsLastHour(ctx: Ctx, now: Date): Promise<number> {
  const [row] = await ctx.db
    .select({ n: count() })
    .from(aiUsage)
    .where(
      and(
        eq(aiUsage.userId, ctx.user.id),
        eq(aiUsage.blocked, ""),
        gt(aiUsage.createdAt, new Date(now.getTime() - 3600_000)),
      ),
    );
  return row?.n ?? 0;
}

/** Moves the allowance to `period`, zeroing the tokens; never backwards, never erasing usage of that week. */
async function advancePeriod(db: Ctx["db"], userId: number, period: string) {
  await db
    .update(aiAllowances)
    .set({ sharedTokens: 0, sharedTokensPeriod: period })
    .where(and(eq(aiAllowances.userId, userId), lt(aiAllowances.sharedTokensPeriod, period)));
}

/** The user's allowance for the current week, created on first use. */
async function currentAllowance(ctx: Ctx, now: Date) {
  const period = weekStart(now);
  await ctx.db.insert(aiAllowances).values({ userId: ctx.user.id, sharedTokensPeriod: period }).onConflictDoNothing();
  await advancePeriod(ctx.db, ctx.user.id, period);
  const [row] = await ctx.db.select().from(aiAllowances).where(eq(aiAllowances.userId, ctx.user.id));
  if (!row) throw new Error("allowance missing");
  return row;
}

async function isUnlimited(ctx: Ctx): Promise<boolean> {
  if (ctx.user.isStaff) return true;
  const [row] = await ctx.db
    .select({ unlimited: aiAllowances.unlimited })
    .from(aiAllowances)
    .where(eq(aiAllowances.userId, ctx.user.id));
  return Boolean(row?.unlimited);
}

/** The configuration a request of `group` would use on the shared side: the enabled route, else the shared row. */
async function sharedChoice(ctx: Ctx, group: TaskGroup): Promise<Selected> {
  const route = await enabledRoute(ctx.db, group);
  return route ? { kind: "route", row: route } : { kind: "shared", row: await sharedSettings(ctx.db) };
}

interface Admission {
  selected: Selected;
  sharedKey: boolean;
  lease: string | null;
}

async function admit(ctx: Ctx, request: AiRequest, now: Date): Promise<Admission> {
  if ((await callsLastHour(ctx, now)) >= env.aiCallsPerHour)
    throw await refuse(ctx, request, "Stundenlimit erreicht", HOURLY_LIMIT, now);
  const own = await ownSettings(ctx.db, ctx.user.id);
  if (own && isEnabled(own)) return { selected: { kind: "own", row: own }, sharedKey: false, lease: null };
  const selected = await sharedChoice(ctx, ACTION_GROUPS[request.action]);
  if (!isEnabled(selected.row)) throw new NoAiError(NOT_CONFIGURED);
  if (await isUnlimited(ctx)) return { selected, sharedKey: true, lease: null };
  const allowance = await currentAllowance(ctx, now);
  const limit = env.sharedFreeTokens;
  if (allowance.sharedTokens >= limit)
    throw await refuse(ctx, request, "Kontingent aufgebraucht", quotaMessage(allowance.sharedTokensPeriod), now);
  const lease = randomUUID();
  const admitted = await ctx.db
    .update(aiAllowances)
    .set({ sharedLease: lease, sharedLeaseUntil: new Date(now.getTime() + LEASE_MS) })
    .where(
      and(
        eq(aiAllowances.userId, ctx.user.id),
        eq(aiAllowances.sharedTokensPeriod, allowance.sharedTokensPeriod),
        lt(aiAllowances.sharedTokens, limit),
        or(isNull(aiAllowances.sharedLease), lte(aiAllowances.sharedLeaseUntil, now)),
      ),
    )
    .returning({ id: aiAllowances.id });
  if (!admitted.length) throw await refuse(ctx, request, "Andere KI-Anfrage lief noch", ANOTHER_RUNNING, now);
  return { selected, sharedKey: true, lease };
}

/** Releases the lease if it is still this operation's (a newer one after expiry stays). */
async function release(db: Ctx["db"], userId: number, lease: string) {
  await db
    .update(aiAllowances)
    .set({ sharedLease: null, sharedLeaseUntil: null })
    .where(and(eq(aiAllowances.userId, userId), eq(aiAllowances.sharedLease, lease)));
}

/** Records the operation's calls and charges their tokens to the week it finished in, atomically. */
async function charge(ctx: Ctx, request: AiRequest, admission: Admission, calls: CallUsage[]) {
  const finishedAt = new Date();
  const period = weekStart(finishedAt);
  const tokens = calls.reduce((sum, call) => sum + call.promptTokens + call.completionTokens, 0);
  await ctx.db.transaction(async (tx) => {
    const db = tx as unknown as Ctx["db"];
    if (admission.lease) await advancePeriod(db, ctx.user.id, period);
    if (calls.length)
      await db.insert(aiUsage).values(
        calls.map((call) => ({
          ...call,
          userId: ctx.user.id,
          createdAt: finishedAt,
          sharedKey: admission.sharedKey,
          action: request.action,
          automatic: request.automatic ?? false,
          jobId: request.jobId ?? null,
        })),
      );
    if (admission.lease) {
      await db
        .update(aiAllowances)
        .set({ sharedTokens: sql`${aiAllowances.sharedTokens} + ${tokens}` })
        .where(and(eq(aiAllowances.userId, ctx.user.id), eq(aiAllowances.sharedTokensPeriod, period)));
      await db
        .update(aiAllowances)
        .set({ sharedCalls: sql`${aiAllowances.sharedCalls} + 1` })
        .where(eq(aiAllowances.userId, ctx.user.id));
      await release(db, ctx.user.id, admission.lease);
    }
  });
}

async function configOf(ctx: Ctx, selected: Selected): Promise<ModelConfig> {
  if (selected.kind === "route") return routeConfig(selected.row, await sharedSettings(ctx.db));
  return settingsConfig(selected.row);
}

/**
 * Runs `run` as one AI operation for the signed-in user: admitted (or refused with NoAiError), on the selected
 * model, recorded and charged once `run` succeeded. See the module comment.
 */
export async function withAi<T>(ctx: Ctx, request: AiRequest, run: (ai: Ai) => Promise<T>): Promise<T> {
  const admission = await admit(ctx, request, new Date());
  try {
    const config = await configOf(ctx, admission.selected).catch((error: unknown) => {
      // A stored configuration that may not be used (endpoint no longer allowed, a route without its key).
      throw error instanceof ConfigError ? new NoAiError(error.message) : error;
    });
    const calls: CallUsage[] = [];
    const ai: Ai = {
      provider: config.provider,
      model: config.model,
      sharedKey: admission.sharedKey,
      async generate(call) {
        const { output, usage } = await structuredCall(config, call);
        calls.push(usage);
        return output;
      },
    };
    const result = await run(ai);
    await charge(ctx, request, admission, calls);
    return result;
  } finally {
    // After a successful charge the lease is already gone; this only matters after a failure.
    if (admission.lease) await release(ctx.db, ctx.user.id, admission.lease);
  }
}

/** One structured call as one operation: `withAi` with a single `generate`. */
export function askAi<S extends z.ZodType>(ctx: Ctx, request: AiRequest & StructuredCall<S>): Promise<z.output<S>> {
  const { name, schema, prompt, ...about } = request;
  return withAi(ctx, about, (ai) => ai.generate({ name, schema, prompt }));
}

/**
 * Can the user use AI now, and on whose key; with `action`, for the model that action would use. Only reads: no
 * hourly hit is counted and nothing is written. One statement, the same for every action, so a page whose sections
 * each ask reads it once (db/read-cache.ts).
 */
export async function aiStatus(ctx: Ctx, action?: AiAction): Promise<AiStatus> {
  const ready = (table: typeof llmSettings | typeof llmTaskRoutes) =>
    sql`${table.provider} <> '' and ${table.model} <> ''`;
  const { rows } = await ctx.db.execute<{
    own: boolean;
    shared: boolean;
    routes: Record<string, boolean> | null;
    unlimited: boolean | null;
    tokens: string | null;
    period: string | null;
  }>(sql`
    select
      exists (select 1 from ${llmSettings} where ${llmSettings.userId} = ${ctx.user.id} and ${ready(llmSettings)}) as own,
      exists (select 1 from ${llmSettings} where ${llmSettings.userId} is null and ${ready(llmSettings)}) as shared,
      (select json_object_agg(${llmTaskRoutes.task}, ${ready(llmTaskRoutes)}) from ${llmTaskRoutes}
        where ${llmTaskRoutes.enabled}) as routes,
      allowance.unlimited, allowance.shared_tokens as tokens, allowance.shared_tokens_period as period
    from (select 1) as one
      left join ${aiAllowances} as allowance on allowance.user_id = ${ctx.user.id}`);
  const facts = rows[0]!;
  if (facts.own) return { available: true, own: true };
  // The enabled route of the action's task group if there is one, else the shared model.
  const routes = facts.routes ?? {};
  // SHARED_LLM_* replaces the shared row (config.ts sharedSettings), so it counts even while the row is empty.
  const shared = facts.shared || sharedFromEnv();
  const configured = action ? (routes[ACTION_GROUPS[action]] ?? shared) : shared || Object.values(routes).some(Boolean);
  if (ctx.user.isStaff || facts.unlimited)
    return { available: configured, own: false, admin: ctx.user.isStaff, unlimited: true };
  const period = weekStart();
  const used = facts.period !== null && facts.period >= period ? Number(facts.tokens) : 0;
  const limit = env.sharedFreeTokens;
  const left = configured ? Math.max(0, limit - used) : 0;
  return { available: left > 0, own: false, left, limit, resetsAt: resetsAt(period) };
}
