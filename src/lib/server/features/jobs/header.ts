// The job page's header writes: status, the
// closing and offer steps, archive, application date, details, tags, the heart, deleting. Each is one command
// `(ctx, jobId, input)`; the job row is locked for the write and scoped to the owner, so a foreign job is a 404.
// The date rules are rules.ts's; the URL part of the details is intake's (changeUrl).
import { and, eq, sql } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { jobs } from "../../db/schema/index.ts";
import { NotFoundError, parse, ValidationError } from "../../errors.ts";
import {
  applicationDateInput,
  detailsInput,
  interestInput,
  MAX_TAGS,
  statusInput,
  TAG_LENGTH,
  tagsInput,
  TOO_MANY_TAGS,
} from "../../../schemas/job.ts";
import { cancelJobTasks } from "../../queue/boss.ts";
import { endRequests } from "../analysis/pipeline.ts";
import { syncSuggestions } from "../planner/suggestions.ts";
import { enqueueJobGeocode } from "./geo.ts";
import { changeUrl } from "./intake.ts";
import { berlinToday, reopen, setApplicationDate, statusChange, withdraw } from "./rules.ts";

type Job = typeof jobs.$inferSelect;
type Tx = Parameters<Parameters<Ctx["db"]["transaction"]>[0]>[0];
type Change = Partial<typeof jobs.$inferInsert>;

export const SAVED = "Gespeichert";
export const NO_OFFER = "Es liegt kein Angebot vor.";

/** Runs `write` with the owner's job locked; a missing or foreign job is a NotFoundError. */
async function withJob<T>(ctx: Ctx, jobId: number, write: (tx: Tx, job: Job) => Promise<T>): Promise<T> {
  return ctx.db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.id, jobId), eq(jobs.ownerId, ctx.user.id)))
      .for("update");
    if (!job) throw new NotFoundError();
    return write(tx, job);
  });
}

/** A change by the user: `updated_at` moves (the column's $onUpdate). It brings the
 *  suggested next steps up to date. */
async function save(tx: Tx, jobId: number, change: Change): Promise<void> {
  await tx.update(jobs).set(change).where(eq(jobs.id, jobId));
  await syncSuggestions(tx, jobId);
}

/** A step on the rail, "Als „…“ markieren", "Absage erhalten". */
export async function changeStatus(ctx: Ctx, jobId: number, input: unknown): Promise<{ notice: string }> {
  const { status } = parse(statusInput, input);
  await withJob(ctx, jobId, (tx, job) => save(tx, jobId, statusChange(job, status, berlinToday())));
  return { notice: SAVED };
}

/** "Ich habe zurückgezogen" / "Ablehnen" (an offer): closed by the user. Nothing happens to a closed job. */
export async function withdrawJob(ctx: Ctx, jobId: number): Promise<{ notice: string }> {
  await withJob(ctx, jobId, async (tx, job) => {
    if (job.status !== "REJECTED") await save(tx, jobId, withdraw(job, berlinToday()));
  });
  return { notice: "Als zurückgezogen markiert" };
}

/** "Rückgängig" on a closed job: back to the step it was closed from. */
export async function reopenJob(ctx: Ctx, jobId: number): Promise<{ notice: string }> {
  await withJob(ctx, jobId, async (tx, job) => {
    if (job.status === "REJECTED") await save(tx, jobId, reopen(job, berlinToday()));
  });
  return { notice: "Wieder offen" };
}

/** "Angebot annehmen" (today) or its "Rückgängig"; only while the job is at OFFER. */
export async function acceptOffer(ctx: Ctx, jobId: number, accepted: boolean): Promise<{ notice: string }> {
  await withJob(ctx, jobId, async (tx, job) => {
    if (job.status !== "OFFER") throw ValidationError.of("__all__", NO_OFFER);
    await save(tx, jobId, { offerAcceptedDate: accepted ? berlinToday() : null });
  });
  return { notice: accepted ? "Angebot angenommen" : SAVED };
}

/**
 * "Archivieren": status and material stay. Archiving an archived job changes nothing. Its background work stops at
 * once: requested AI results end, every queued or running task about the job is cancelled (a running AI call
 * aborts), and no automatic AI result is built for it any more (analysis/pipeline.ts isFreshJob).
 */
export async function archiveJob(ctx: Ctx, jobId: number): Promise<{ notice: string }> {
  const archived = await withJob(ctx, jobId, async (tx, job) => {
    if (job.archivedAt !== null) return false;
    await save(tx, jobId, { archivedAt: new Date() });
    await endRequests(tx, [jobId]);
    return true;
  });
  if (archived) await cancelJobTasks([jobId]);
  return { notice: "Bewerbung archiviert" };
}

/** "Wiederherstellen". */
export async function restoreJob(ctx: Ctx, jobId: number): Promise<{ notice: string }> {
  await withJob(ctx, jobId, (tx) => save(tx, jobId, { archivedAt: null }));
  return { notice: "Bewerbung wiederhergestellt" };
}

/** "Bewerbung abgeschickt am": a NEW job moves to APPLIED. */
export async function saveApplicationDate(ctx: Ctx, jobId: number, input: unknown): Promise<{ notice: string }> {
  const { application_date } = parse(applicationDateInput, input);
  await withJob(ctx, jobId, (tx, job) => save(tx, jobId, setApplicationDate(job, application_date, berlinToday())));
  return { notice: SAVED };
}

/**
 * "Angaben bearbeiten": title, company, location, link, work mode and (when given) the application date. Fields
 * left out keep their value. A changed link goes through intake (validation, duplicates, a new fetch) first, so a
 * refused link saves nothing.
 */
export async function saveDetails(ctx: Ctx, jobId: number, input: unknown): Promise<{ notice: string }> {
  const fields = parse(detailsInput, input);
  const [current] = await ctx.db
    .select({ url: jobs.url })
    .from(jobs)
    .where(and(eq(jobs.id, jobId), eq(jobs.ownerId, ctx.user.id)));
  if (!current) throw new NotFoundError();
  if (fields.url !== undefined && fields.url !== current.url) await changeUrl(ctx, jobId, fields.url);
  const moved = await withJob(ctx, jobId, async (tx, job) => {
    const change: Change = {};
    if (fields.title !== undefined) change.title = fields.title;
    if (fields.company !== undefined) change.company = fields.company;
    if (fields.location !== undefined) change.location = fields.location;
    if (fields.work_mode !== undefined) change.workMode = fields.work_mode;
    if (fields.application_date) Object.assign(change, setApplicationDate(job, fields.application_date, berlinToday()));
    // The old save always touched updated_at, also without a change.
    await save(tx, jobId, Object.keys(change).length ? change : { updatedAt: new Date() });
    return (change.company ?? job.company) !== job.company || (change.location ?? job.location) !== job.location;
  });
  // A new place: the worker looks it up on the map (geo.ts).
  if (moved) await enqueueJobGeocode(jobId);
  return { notice: SAVED };
}

/**
 * The tags: `tags` (comma separated, default the saved ones) plus `add_tag` minus `remove_tag`, trimmed, unique
 * ignoring case, at most 10 of at most 40 characters.
 */
export function mergeTags(saved: string[], input: { tags?: string; add_tag?: string; remove_tag?: string }): string[] {
  const removed = (input.remove_tag ?? "").trim().toLowerCase();
  const tags: string[] = [];
  for (const raw of [...(input.tags ?? saved.join(", ")).split(","), input.add_tag ?? ""]) {
    const value = raw.trim();
    const key = value.toLowerCase();
    if (value && key !== removed && !tags.some((tag) => tag.toLowerCase() === key)) tags.push(value);
  }
  if (tags.length > MAX_TAGS || tags.some((tag) => tag.length > TAG_LENGTH))
    throw ValidationError.of("tags", TOO_MANY_TAGS);
  return tags;
}

export async function saveTags(ctx: Ctx, jobId: number, input: unknown): Promise<{ notice: string }> {
  const fields = parse(tagsInput, input);
  await withJob(ctx, jobId, (tx, job) => save(tx, jobId, { tags: mergeTags(job.tags, fields) }));
  return { notice: SAVED };
}

/** The heart: a rating, not a change of the application, so `updated_at` stays. */
export async function setInterest(ctx: Ctx, jobId: number, input: unknown): Promise<{ interest: number | null }> {
  const { interest } = parse(interestInput, input);
  const updated = await ctx.db
    .update(jobs)
    .set({ interest, updatedAt: sql`${jobs.updatedAt}` })
    .where(and(eq(jobs.id, jobId), eq(jobs.ownerId, ctx.user.id)))
    .returning({ id: jobs.id });
  if (!updated.length) throw new NotFoundError();
  return { interest };
}

/**
 * "Löschen": the job with its notes, documents, tasks, contacts and sources. Every queued or running task about it
 * is cancelled (a running AI call aborts).
 */
export async function deleteJob(ctx: Ctx, jobId: number): Promise<void> {
  const deleted = await ctx.db
    .delete(jobs)
    .where(and(eq(jobs.id, jobId), eq(jobs.ownerId, ctx.user.id)))
    .returning({ id: jobs.id });
  if (!deleted.length) throw new NotFoundError();
  await cancelJobTasks([jobId]);
}
