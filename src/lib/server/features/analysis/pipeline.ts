/**
 * What every AI result of a job shares: when the
 * worker may build one without a click, how a click asks for one, the keyed task per result kind, how a failure is
 * stored, and "Neu analysieren". A result kind (requirements, digest, company_brief, fit, wish_fit) brings only its
 * inputs, its fingerprint and its AI call; everything below is the same for all of them.
 *
 * ## Defining a result
 *
 * ```ts
 * // features/analysis/digest.ts
 * export const digestStep = defineStep({
 *   kind: "digest",
 *   action: "digest",                 // the AI action: routing, usage label, aiStatus
 *   preference: "aiParsing",          // the owner's "automatic AI" switch the worker respects
 *   failed: "Die Zusammenfassung ist fehlgeschlagen. Bitte versuche es erneut.", // stored for unexpected errors
 *   async inputs(db, jobId) {         // what it is built from; throw ResultError("Ohne Stellenbeschreibung …")
 *     return { title, company, description };
 *   },
 *   fingerprint: (input) => fingerprint("digest", DIGEST_VERSION, plainText(input.description)),
 *   automatic: (input) => input.descriptionSource !== "page-text", // optional: may the worker build it unasked?
 *   async build(ctx, input, request) { // request = {action, automatic, jobId}: pass it to askAi
 *     const raw = await askAi(ctx, { ...request, name: "Digest", schema: Digest, prompt });
 *     return { data: clean(raw, input.description), model: `${…}` };
 *   },
 * });
 * ```
 *
 * `defineStep` registers the task `analysis-<kind>`, keyed `<kind>:<jobId>`. Import the module once from
 * `queue/register.ts` (the worker) and from the route that requests it (the web process).
 *
 * ## Running it
 *
 * - **Automatic** (no click): `enqueueStep(kind, jobId)` or, after the listing changed, `listingSettled(jobId)`,
 *   which enqueues every registered step for a fresh job. The run skips unless the job is fresh (`isFresh`: created
 *   or captured within 2 days), the step's `automatic` predicate holds, the owner allows it (`preference`), AI is
 *   available and the hourly limit not reached (`readyForAi`, which only reads), and the result is not already built
 *   or failed for the same inputs (same fingerprint). "No AI right now" is not stored; any other failure is, so the
 *   worker does not retry it in a loop.
 * - **A click** (or the job page starting it on a visit): `requestStep(ctx, jobId, kind)` checks the owner (404)
 *   and that AI is available (else `ValidationError` with `NO_AI` under `__all__`), marks the row `pending` (the job
 *   then counts as processing, see jobs/processing.ts) and enqueues the task. A run that finds its row `pending`
 *   is a requested one: it ignores freshness and preferences and always ends with a stored result or a stored
 *   failure message, also for "no AI", so the click ends visibly. Several kinds at once: `markPending` +
 *   `enqueueStep`.
 * - **Archived**: nothing is built, not even on a click (`ARCHIVED`), and an open request ends. "Wiederherstellen"
 *   allows it again.
 * - The row is written with one upsert in a transaction that also sends the live update (`notify` → the job page's
 *   load runs again). The AI call itself runs outside any transaction.
 *
 * ## Reading it
 *
 * `results(db, jobId)` returns the rows by kind; `stateOf(row, currentFingerprint)` says `missing`, `pending`,
 * `ready`, `failed` or `stale` (built or failed for other inputs than today's). Messages: `row.error`, German,
 * at most 300 characters.
 *
 * ## Errors in `inputs` and `build`
 *
 * `ResultError` and `NoAiError` carry a German message that is stored as it is; anything else is logged and stored
 * as the step's `failed` message.
 *
 * ## The chain after a parse
 *
 * The parse task (jobs/tasks.ts) calls `afterParse(jobId)` once it wrote an analysis: the list's fit score follows,
 * then the AI extraction (`requirements`, extract.ts) runs for a fresh or requested job, and its `after` hook calls
 * `listingSettled(jobId, {except: ["requirements"]})`, which enqueues every other registered step. A step's optional
 * `after(jobId)` runs after every run of its task (fit.ts refreshes the fit score there).
 * `reanalyze(ctx, jobId)` ("Neu analysieren") parses the latest capture again in the request and continues the same
 * chain with `anyAge`, so old jobs are read too. `sweepPending()` (tasks.ts, every 5 minutes) re-enqueues requested
 * rows whose run was lost. Tests drain a kind's task with `stepTask(kind)`.
 *
 * Step modules import this one, never the other way round (it would read `steps` before it exists).
 */
import { aiFailureMessage, describeAiError } from "../../ai/errors.ts";
import { and, count, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import type { AiRequest } from "../../ai/client.ts";
import { aiStatus, NoAiError, type AiAction } from "../../ai/client.ts";
import type { Ctx } from "../../context.ts";
import { getDb, type Db } from "../../db/client.ts";
import {
  aiUsage,
  analysisResults,
  jobAnalysis,
  jobs,
  jobSnapshots,
  profiles,
  users,
  type ResultData,
  type ResultKind,
  type ResultStatus,
} from "../../db/schema/index.ts";
import { env } from "../../env.ts";
import { NotFoundError, ValidationError } from "../../errors.ts";
import { notify } from "../../live/notify.ts";
import { defineTask, enqueue, type TaskDefinition } from "../../queue/boss.ts";
import { taskCancelled } from "../../queue/signal.ts";
import { analyzeJob } from "../jobs/analyze.ts";
import { refreshFitScores } from "./score.ts";

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Row = typeof analysisResults.$inferSelect;

/** The answer to a click when no AI can be used. */
export const NO_AI = "Gerade ist keine KI verfügbar. Prüfe den KI-Zugang in den Einstellungen.";

/** The answer to a click on an archived job: analysing it would only spend tokens. */
export const ARCHIVED = "Archivierte Bewerbungen werden nicht analysiert. Stelle die Bewerbung zuerst wieder her.";

/** A job or capture younger than this gets AI results without a click. */
export const FRESH_MS = 2 * 24 * 3600_000;

/** Stored failure messages are cut to this length (old `str(exc)[:300]`). */
const ERROR_MAX = 300;

/** A pending row older than this is enqueued again by the sweep (a worker died while it ran). */
const PENDING_STALE = "10 minutes";

/** A reason a result cannot be built, in German, shown and stored as it is. */
export class ResultError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResultError";
  }
}

/** The owner's switch for automatic AI (Einstellungen › KI): parsing (requirements, digest) or matching. */
export type Preference = "aiParsing" | "aiMatching";

/** What a step built: the data, the model that wrote it, and optional extra writes in the storing transaction. */
export interface Built<K extends ResultKind> {
  data: ResultData[K];
  /** "provider:model". */
  model: string;
  /** The inputs the data stands for, when the build changed them (the extraction rewrites the description). */
  fingerprint?: string;
  /** Extra writes in the transaction that stores the row; `false` drops the result (inputs changed meanwhile). */
  apply?: (tx: Tx) => Promise<boolean | void>;
}

export interface Step<K extends ResultKind, I> {
  kind: K;
  action: AiAction;
  preference: Preference;
  /** Stored when the build fails for a reason that has no message of its own. */
  failed: string;
  /** What the result is built from. Throws ResultError when it cannot be built. */
  inputs(db: Db, jobId: number): Promise<I>;
  fingerprint(inputs: I): string;
  /** May the worker build it without a click from these inputs? Default: yes. */
  automatic?(inputs: I): boolean;
  build(ctx: Ctx, inputs: I, request: AiRequest): Promise<Built<K>>;
  /** A failure keeps the previous data and its fingerprint shown (the requirements); default: it replaces them. */
  failureKeepsData?: boolean;
  /** Runs after every run of the task, also a skipped one (the extraction continues with the other results). */
  after?(jobId: number): Promise<void>;
}

interface Registered {
  // The registry holds steps of every kind; each is only ever called with its own inputs.
  step: Step<ResultKind, unknown>;
  task: TaskDefinition<StepPayload>;
}

/** A step task's data. `anyAge`: an unrequested run builds also for a job that is no longer fresh. */
export interface StepPayload {
  jobId: number;
  anyAge?: boolean;
}

const steps = new Map<ResultKind, Registered>();

/** Registers a result kind and its keyed task `analysis-<kind>`. */
export function defineStep<K extends ResultKind, I>(step: Step<K, I>): Step<K, I> {
  const task = defineTask<StepPayload>({
    name: `analysis-${step.kind}`,
    retryLimit: 1,
    retryDelay: 30,
    async handler({ jobId, anyAge }) {
      await runStep(step.kind, jobId, { anyAge });
      await step.after?.(jobId);
    },
  });
  steps.set(step.kind, { step: step as unknown as Step<ResultKind, unknown>, task });
  return step;
}

function registered(kind: ResultKind): Registered {
  const entry = steps.get(kind);
  if (!entry) throw new Error(`analysis step ${kind} is not registered (import its module)`);
  return entry;
}

export { fingerprint } from "./fingerprint.ts";

// --- Who, when, whether --------------------------------------------------------------------------------------------

/** The context of the job's owner, for work the worker does on their behalf; null for a missing job. */
export async function ownerCtx(db: Db, jobId: number): Promise<Ctx | null> {
  const [owner] = await db
    .select({ id: users.id, email: users.email, firstName: users.firstName, isStaff: users.isStaff })
    .from(jobs)
    .innerJoin(users, eq(users.id, jobs.ownerId))
    .where(eq(jobs.id, jobId));
  return owner ? { db, user: owner } : null;
}

/** Throws NotFoundError unless the job is the user's. */
export async function ownJob(ctx: Ctx, jobId: number): Promise<void> {
  const [job] = await ctx.db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.id, jobId), eq(jobs.ownerId, ctx.user.id)));
  if (!job) throw new NotFoundError();
}

/** Is the job archived? */
async function isArchived(db: Db, jobId: number): Promise<boolean> {
  const [job] = await db.select({ archivedAt: jobs.archivedAt }).from(jobs).where(eq(jobs.id, jobId));
  return Boolean(job?.archivedAt);
}

/** `ownJob`, and the job may be analysed: ValidationError ARCHIVED for an archived one. */
export async function analysableJob(ctx: Ctx, jobId: number): Promise<void> {
  await ownJob(ctx, jobId);
  if (await isArchived(ctx.db, jobId)) throw ValidationError.of("__all__", ARCHIVED);
}

/** Created or captured within the last 2 days: older jobs get AI results only on a click. */
export function isFresh(job: { createdAt: Date }, latestCapture: Date | null, now = new Date()): boolean {
  const since = now.getTime() - FRESH_MS;
  return job.createdAt.getTime() >= since || (latestCapture !== null && latestCapture.getTime() >= since);
}

/** `isFresh` for a stored job. An archived job is never fresh: archiving ends its automatic AI results. */
export async function isFreshJob(db: Db, jobId: number, now = new Date()): Promise<boolean> {
  const [row] = await db
    .select({
      createdAt: jobs.createdAt,
      captured: sql<Date | null>`(select max(${jobSnapshots.capturedAt}) from ${jobSnapshots} where ${jobSnapshots.jobId} = ${jobs.id})`,
    })
    .from(jobs)
    .where(and(eq(jobs.id, jobId), isNull(jobs.archivedAt)));
  if (!row) return false;
  return isFresh(row, row.captured === null ? null : new Date(row.captured), now);
}

/** The owner's automatic-AI switches; a user without a profile row has the defaults (on). */
export async function preferences(db: Db, userId: number): Promise<Record<Preference, boolean>> {
  const [row] = await db
    .select({ aiParsing: profiles.aiParsing, aiMatching: profiles.aiMatching })
    .from(profiles)
    .where(eq(profiles.userId, userId));
  return row ?? { aiParsing: true, aiMatching: true };
}

/**
 * May the worker spend an AI call for the user now: they allow it, they have access to the
 * action's model, and they are under the hourly limit. Only reads: the check uses up nothing.
 */
export async function readyForAi(ctx: Ctx, preference: Preference, action: AiAction): Promise<boolean> {
  if (!(await preferences(ctx.db, ctx.user.id))[preference]) return false;
  if (!(await aiStatus(ctx, action)).available) return false;
  const [row] = await ctx.db
    .select({ n: count() })
    .from(aiUsage)
    .where(
      and(
        eq(aiUsage.userId, ctx.user.id),
        eq(aiUsage.blocked, ""),
        gt(aiUsage.createdAt, new Date(Date.now() - 3600_000)),
      ),
    );
  return (row?.n ?? 0) < env.aiCallsPerHour;
}

// --- Rows ----------------------------------------------------------------------------------------------------------

/** The job's result rows by kind. */
export async function results(db: Db | Tx, jobId: number): Promise<Partial<Record<ResultKind, Row>>> {
  const rows = await db.select().from(analysisResults).where(eq(analysisResults.jobId, jobId));
  return Object.fromEntries(rows.map((row) => [row.kind, row]));
}

/** Where a result stands against the inputs it would be built from today. */
export function stateOf(row: Pick<Row, "status" | "inputFingerprint"> | undefined, current: string): ResultStatus {
  if (!row || row.status === "missing") return "missing";
  if (row.status === "pending") return "pending";
  if (row.status === "stale" || row.inputFingerprint !== current) return "stale";
  return row.status;
}

/** Stores a built result in one upsert and tells the owner's open pages. Returns false when `apply` dropped it. */
async function storeBuilt<K extends ResultKind>(
  ctx: Ctx,
  jobId: number,
  kind: K,
  built: Built<K>,
  inputs: string,
): Promise<boolean> {
  return ctx.db.transaction(async (tx) => {
    if (built.apply && (await built.apply(tx)) === false) return false;
    const values = {
      status: "ready" as const,
      error: "",
      inputFingerprint: built.fingerprint ?? inputs,
      data: built.data,
      model: built.model.slice(0, 260),
      readyAt: new Date(),
      updatedAt: new Date(),
    };
    await tx
      .insert(analysisResults)
      .values({ jobId, kind, ...values })
      .onConflictDoUpdate({ target: [analysisResults.jobId, analysisResults.kind], set: values });
    await notify(tx, { userId: ctx.user.id, topic: "job", id: jobId });
    return true;
  });
}

/**
 * Stores a failure message on the result. `keepData`: a row with data keeps it and its fingerprint (only the status
 * and message change), so what was shown stays shown.
 */
export async function storeFailure(
  db: Db,
  owner: number,
  jobId: number,
  kind: ResultKind,
  message: string,
  inputs: string,
  { keepData = false } = {},
): Promise<void> {
  const error = message.slice(0, ERROR_MAX);
  await db.transaction(async (tx) => {
    await tx
      .insert(analysisResults)
      .values({ jobId, kind, status: "failed", error, inputFingerprint: inputs })
      .onConflictDoUpdate({
        target: [analysisResults.jobId, analysisResults.kind],
        set: {
          status: "failed",
          error,
          inputFingerprint: keepData
            ? sql`case when ${analysisResults.data} is null then ${inputs} else ${analysisResults.inputFingerprint} end`
            : inputs,
          updatedAt: new Date(),
        },
      });
    await notify(tx, { userId: owner, topic: "job", id: jobId });
  });
}

/** Marks results as requested: their next run counts as a click. The caller has checked the owner. */
export async function markPending(db: Db | Tx, owner: number, jobId: number, kinds: ResultKind[]): Promise<void> {
  if (!kinds.length) return;
  await db
    .insert(analysisResults)
    .values(kinds.map((kind) => ({ jobId, kind, status: "pending" as const })))
    .onConflictDoUpdate({
      target: [analysisResults.jobId, analysisResults.kind],
      set: { status: "pending", updatedAt: new Date() },
    });
  await notify(db, { userId: owner, topic: "job", id: jobId });
}

/**
 * Archiving: the job's requested results go back to what they showed, so the page stops waiting for them (their
 * tasks are cancelled, see queue/boss.ts cancelJobTasks). Returns whether any changed.
 */
export async function endRequests(db: Db | Tx, jobIds: number[]): Promise<boolean> {
  if (!jobIds.length) return false;
  const ended = await db
    .update(analysisResults)
    .set({
      status: sql`case when ${analysisResults.data} is null then 'missing' else 'ready' end`,
      updatedAt: new Date(),
    })
    .where(and(inArray(analysisResults.jobId, jobIds), eq(analysisResults.status, "pending")))
    .returning({ jobId: analysisResults.jobId });
  return ended.length > 0;
}

/**
 * Ends a request that turned out to have nothing to build (an ad without requirements has no fit): the row goes back
 * to what it showed, without a message.
 */
export async function settle(db: Db | Tx, owner: number, jobId: number, kinds: ResultKind[]): Promise<void> {
  if (!kinds.length) return;
  const settled = await db
    .update(analysisResults)
    .set({
      status: sql`case when ${analysisResults.data} is null then 'missing' else 'ready' end`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(analysisResults.jobId, jobId),
        inArray(analysisResults.kind, kinds),
        eq(analysisResults.status, "pending"),
      ),
    )
    .returning({ kind: analysisResults.kind });
  if (settled.length) await notify(db, { userId: owner, topic: "job", id: jobId });
}

// --- Running -------------------------------------------------------------------------------------------------------

/** The German message a failure is stored with. */
export function failureMessage(error: unknown, fallback: string): string {
  if (error instanceof NoAiError || error instanceof ResultError || error instanceof ValidationError)
    return error.message;
  return aiFailureMessage(error, fallback);
}

export type RunOutcome = "ready" | "failed" | "skipped" | "current" | "dropped";

/**
 * How a step waits for the owner's other AI operation. A shared-key user runs one metered operation at a time (the
 * lease in ai/client.ts), but a fresh job enqueues several steps at once, and the job page requests some on a visit:
 * the old worker ran them one after another, here they are tasks that would refuse each other. Tests shorten it.
 */
export const LEASE_WAIT = { everyMs: 2_000, forMs: 5 * 60_000 };

/** Runs `build`, again while it is refused only because another of the owner's AI operations holds the lease. */
async function waitingForLease<T>(build: () => Promise<T>): Promise<T> {
  const until = Date.now() + LEASE_WAIT.forMs;
  for (;;) {
    try {
      return await build();
    } catch (error) {
      const busy = error instanceof NoAiError && error.reason === "Andere KI-Anfrage lief noch";
      if (!busy || Date.now() >= until || taskCancelled()) throw error;
      await new Promise((done) => setTimeout(done, LEASE_WAIT.everyMs));
    }
  }
}

/**
 * One run of a step for a job (the task's handler). A `pending` row makes it a requested run (see the module
 * comment). Never throws for a failed build: the failure is stored (or, automatic and "no AI", skipped).
 */
export async function runStep(kind: ResultKind, jobId: number, { anyAge = false } = {}): Promise<RunOutcome> {
  const { step } = registered(kind);
  const db = getDb();
  const ctx = await ownerCtx(db, jobId);
  if (!ctx) return "skipped";
  if (await isArchived(db, jobId)) {
    await settle(db, ctx.user.id, jobId, [kind]);
    return "skipped";
  }
  const row = (await results(db, jobId))[kind];
  const requested = row?.status === "pending";
  const keepData = step.failureKeepsData ?? false;

  let inputs: unknown;
  try {
    inputs = await step.inputs(db, jobId);
  } catch (error) {
    if (!(error instanceof ResultError)) throw error;
    // Nothing to build from: only a click hears about it.
    if (requested)
      await storeFailure(db, ctx.user.id, jobId, kind, error.message, row?.inputFingerprint ?? "", { keepData });
    return requested ? "failed" : "skipped";
  }
  const current = step.fingerprint(inputs);

  if (!requested) {
    if (row && (row.status === "ready" || row.status === "failed") && row.inputFingerprint === current)
      return "current";
    if (step.automatic && !step.automatic(inputs)) return "skipped";
    if (!anyAge && !(await isFreshJob(db, jobId))) return "skipped";
    if (!(await readyForAi(ctx, step.preference, step.action))) return "skipped";
  }

  try {
    const built = await waitingForLease(() =>
      step.build(ctx, inputs, { action: step.action, automatic: !requested, jobId }),
    );
    // Cancelled meanwhile (the job was archived or deleted): nothing is stored.
    if (taskCancelled()) return "dropped";
    return (await storeBuilt(ctx, jobId, kind, built, current)) ? "ready" : "dropped";
  } catch (error) {
    if (taskCancelled()) return "skipped";
    // "No AI right now" is not stored for a run nobody asked for: readyForAi predicts it, a later run may work.
    if (error instanceof NoAiError && !requested) return "skipped";
    if (!(error instanceof NoAiError || error instanceof ResultError))
      console.warn(`analysis ${kind} for job ${jobId} failed`, describeAiError(error));
    await storeFailure(db, ctx.user.id, jobId, kind, failureMessage(error, step.failed), current, { keepData });
    return "failed";
  }
}

/** The task of a registered step (tests drain it). */
export function stepTask(kind: ResultKind): TaskDefinition<StepPayload> {
  return registered(kind).task;
}

/** Enqueues a step's keyed task; a waiting one with the same key is not queued twice. */
export async function enqueueStep(kind: ResultKind, jobId: number, { anyAge = false } = {}): Promise<void> {
  await enqueue(registered(kind).task, anyAge ? { jobId, anyAge } : { jobId }, { key: `${kind}:${jobId}` });
}

/** The registered kinds (the modules imported in this process). */
export function registeredKinds(): ResultKind[] {
  return [...steps.keys()];
}

/**
 * A click asks for one result: the owner's job (404 otherwise), not archived (ARCHIVED), AI available (else ValidationError NO_AI), then the
 * row is pending and its task enqueued. Already pending: nothing more happens.
 */
export async function requestStep(ctx: Ctx, jobId: number, kind: ResultKind): Promise<void> {
  const { step } = registered(kind);
  await analysableJob(ctx, jobId);
  if (!(await aiStatus(ctx, step.action)).available) throw ValidationError.of("__all__", NO_AI);
  await ctx.db.transaction((tx) => markPending(tx, ctx.user.id, jobId, [kind]));
  await enqueueStep(kind, jobId);
}

/**
 * The listing is parsed and (where needed) extracted: the other results may be built now. Enqueues every requested
 * step and, for a fresh job, every registered one; each run decides for itself.
 */
export async function listingSettled(jobId: number, { except = [] as ResultKind[] } = {}): Promise<void> {
  const db = getDb();
  const fresh = await isFreshJob(db, jobId);
  const pending = new Set(
    (
      await db
        .select({ kind: analysisResults.kind })
        .from(analysisResults)
        .where(and(eq(analysisResults.jobId, jobId), eq(analysisResults.status, "pending")))
    ).map((row) => row.kind),
  );
  for (const kind of registeredKinds())
    if (!except.includes(kind) && (fresh || pending.has(kind))) await enqueueStep(kind, jobId);
}

// --- After a parse, Neu analysieren --------------------------------------------------------------------------------

/**
 * The parse task wrote the analysis (features/jobs/tasks.ts): the fit score follows the requirements the parse may
 * have changed, then the AI extraction (kind `requirements`) runs for a fresh job, for a requested one, or with
 * `anyAge` ("Neu analysieren"); its step continues with `listingSettled`.
 */
export async function afterParse(jobId: number, { anyAge = false } = {}): Promise<void> {
  const db = getDb();
  await refreshFitScores(db, { jobId });
  if (!steps.has("requirements")) return listingSettled(jobId);
  const pending = (await results(db, jobId)).requirements?.status === "pending";
  if (anyAge || pending || (await isFreshJob(db, jobId))) await enqueueStep("requirements", jobId, { anyAge });
}

/**
 * "Neu analysieren": parses the latest capture again, here (no AI, quick); where the parse
 * still leaves gaps (only a page-title guess, no description, no requirements) the AI reads the page in the worker,
 * whatever the job's age, if the owner allows automatic parsing AI. AI results for the same ad text stay.
 */
export async function reanalyze(ctx: Ctx, jobId: number): Promise<{ notice: string }> {
  await analysableJob(ctx, jobId);
  const [snapshot] = await ctx.db
    .select({ id: jobSnapshots.id })
    .from(jobSnapshots)
    .where(eq(jobSnapshots.jobId, jobId))
    .limit(1);
  if (!snapshot) throw ValidationError.of("__all__", "Keine gespeicherte Anzeige zum Analysieren.");
  await analyzeJob(ctx.db, jobId, { force: true });
  await afterParse(jobId, { anyAge: true });
  const [analysis] = await ctx.db
    .select({ status: jobAnalysis.status })
    .from(jobAnalysis)
    .where(eq(jobAnalysis.jobId, jobId));
  return { notice: analysis?.status === "failed" ? REANALYZE_FAILED : REANALYZED };
}

export const REANALYZED = "Analyse abgeschlossen";
export const REANALYZE_FAILED = "Analyse mit Fehlern, Details unter „Erkannte Daten“.";

// --- Sweep ---------------------------------------------------------------------------------------------------------

/** Requested results whose run was lost (a worker died): enqueued again. Returns how many. */
export async function sweepPending(): Promise<number> {
  const db = getDb();
  const rows = await db
    .select({ jobId: analysisResults.jobId, kind: analysisResults.kind })
    .from(analysisResults)
    .innerJoin(jobs, eq(jobs.id, analysisResults.jobId))
    .where(
      and(
        isNull(jobs.archivedAt),
        eq(analysisResults.status, "pending"),
        lt(analysisResults.updatedAt, sql`now() - ${sql.raw(`interval '${PENDING_STALE}'`)}`),
        inArray(analysisResults.kind, registeredKinds()),
      ),
    );
  for (const { jobId, kind } of rows) await enqueueStep(kind, jobId);
  return rows.length;
}
