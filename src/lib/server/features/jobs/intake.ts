// Saving jobs: every creation channel enters here. Nothing is fetched, parsed or geocoded
// while saving; that is queued work (tasks.ts).
import { randomUUID } from "node:crypto";
import { and, asc, count, eq, inArray, ne, sql } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { jobImports, jobs, jobSnapshots, JOB_STATUSES, users, type JobStatus } from "../../db/schema/index.ts";
import { NotFoundError, ValidationError } from "../../errors.ts";
import { checkCount } from "../../limits.ts";
import { MESSAGES } from "../../../schemas/fields.ts";
import { FetchError, fetchPage } from "./fetching.ts";
import { enqueueJobGeocode } from "./geo.ts";
import { parse } from "./parser.ts";
import { syncSuggestions } from "../planner/suggestions.ts";
import { berlinToday, statusChange } from "./rules.ts";
import { addSnapshot, type Source, type Tx } from "./snapshots.ts";
import { enqueueFetch, enqueueParse, fetchSettings } from "./tasks.ts";
import { normalizeUrl, urlAliases } from "./urls.ts";

export const SAVE_MODES = ["capture", "link", "manual"] as const;
export type SaveMode = (typeof SAVE_MODES)[number];

export const DUPLICATE_URL = "Dieser Link gehört bereits zu einer anderen gespeicherten Bewerbung.";

export interface SaveJob {
  /** capture: extension or pasted content; link: fetched in the background; manual: explicit fields only. */
  mode: SaveMode;
  source: Source;
  url?: string;
  text?: string;
  structuredData?: unknown;
  pageTitle?: string;
  capturedAt?: Date;
  title?: string;
  company?: string;
  location?: string;
  status?: JobStatus;
}

export interface Saved {
  id: number;
  created: boolean;
}

export interface SaveOptions {
  /** Runs in the save's transaction once the job exists and is locked; a throw undoes the whole save. */
  within?: (tx: Tx, saved: Saved) => Promise<void>;
}

/** Throws unless `url` is an absolute http(s) URL. */
function checkUrl(url: string, field = "url"): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw ValidationError.of(field, MESSAGES.url);
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname)
    throw ValidationError.of(field, MESSAGES.url);
}

/**
 * Saves a job, or finds the one already saved under the same link (also archived ones and older URL variants).
 * An existing job keeps its user-edited fields and its application status. Saves of one user run one at a time, so
 * the job limit holds and two saves of the same link cannot create two jobs.
 */
export async function saveJob(ctx: Ctx, input: SaveJob, options: SaveOptions = {}): Promise<Saved> {
  const url = (input.url ?? "").trim();
  const text = input.text ?? "";
  const title = (input.title ?? "").trim();
  const company = (input.company ?? "").trim();
  const status = input.status ?? "NEW";
  if (!SAVE_MODES.includes(input.mode)) throw ValidationError.of("__all__", "Unbekannte Art der Erfassung.");
  if (url) {
    if (url.length > 2000) throw ValidationError.of("__all__", "Der Link ist zu lang.");
    checkUrl(url);
  }
  if (input.mode === "link" && !url) throw ValidationError.of("__all__", "Bitte einen Link eingeben.");
  if (input.mode === "manual" && !(title && company))
    throw ValidationError.of("__all__", "Bitte Stelle und Firma eingeben.");
  if (input.mode === "capture" && !(url || text.trim() || input.structuredData))
    throw ValidationError.of("__all__", "Bitte einen Link oder Anzeigentext eingeben.");
  if (!JOB_STATUSES.includes(status)) throw ValidationError.of("__all__", "Ungültiger Status.");

  const canonical = url ? normalizeUrl(url) : `manual:${randomUUID()}`;
  const effects = { fetch: false, parse: false };
  const saved = await ctx.db.transaction(async (tx) => {
    await tx.execute(sql`select 1 from ${users} where ${users.id} = ${ctx.user.id} for update`);
    const [existing] = url
      ? await tx
          .select({ id: jobs.id })
          .from(jobs)
          .where(and(eq(jobs.ownerId, ctx.user.id), inArray(jobs.canonicalUrl, urlAliases(canonical))))
          .orderBy(asc(jobs.createdAt), asc(jobs.id))
          .limit(1)
      : [];
    let id: number;
    if (existing) id = existing.id;
    else {
      // Re-saving a known job always works; only new jobs count against the limit.
      const [{ total } = { total: 0 }] = await tx
        .select({ total: count() })
        .from(jobs)
        .where(eq(jobs.ownerId, ctx.user.id));
      checkCount(total, "JOBS_PER_USER", "gespeicherte Stellen");
      const [job] = await tx
        .insert(jobs)
        .values({
          ownerId: ctx.user.id,
          url,
          canonicalUrl: canonical,
          title: title.slice(0, 500),
          company: company.slice(0, 300),
          location: (input.location ?? "").trim().slice(0, 300),
          ...statusChange(null, status, berlinToday()),
        })
        .returning({ id: jobs.id });
      id = job!.id;
      // Saved as already submitted: the suggested next steps start.
      await syncSuggestions(tx, id);
    }
    await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, id)).for("update");

    if (input.mode === "capture" || text || input.structuredData) {
      const snapshot = await addSnapshot(tx, id, {
        source: input.source,
        sourceUrl: url,
        pageTitle: input.pageTitle || title,
        rawText: text,
        structuredData: input.structuredData ?? null,
        ...(input.capturedAt ? { capturedAt: input.capturedAt } : {}),
      });
      effects.parse = snapshot !== null;
      // A capture replaces any fetch: an in-flight one sees the changed state and drops its result.
      await tx.update(jobImports).set({ state: "complete", error: "" }).where(eq(jobImports.jobId, id));
    } else if (input.mode === "link") {
      const [snapshot] = await tx
        .select({ id: jobSnapshots.id })
        .from(jobSnapshots)
        .where(eq(jobSnapshots.jobId, id))
        .limit(1);
      if (!snapshot) {
        const [task] = await tx
          .insert(jobImports)
          .values({ jobId: id, source: input.source })
          .onConflictDoNothing()
          .returning({ id: jobImports.id });
        effects.fetch = task !== undefined;
      }
    }
    const result = { id, created: !existing };
    await options.within?.(tx, result);
    return result;
  });
  if (effects.fetch) await enqueueFetch(saved.id);
  if (effects.parse) await enqueueParse(saved.id);
  // A new job with a company or location goes on the map (geo.ts).
  if (saved.created && (company || input.location?.trim())) await enqueueJobGeocode(saved.id);
  return saved;
}

/**
 * Changes a job's link without touching its captured sources or merging another saved job.
 * An unfinished fetch restarts with the new link; without a link it is dropped.
 */
export async function changeUrl(ctx: Ctx, jobId: number, rawUrl: string): Promise<void> {
  const url = rawUrl.trim();
  if (url.length > 2000) throw ValidationError.of("url", MESSAGES.maxLength(2000, url.length));
  if (url) checkUrl(url);
  const canonical = url ? normalizeUrl(url) : `manual:${randomUUID()}`;
  let refetch = false;
  try {
    await ctx.db.transaction(async (tx) => {
      const [current] = await tx
        .select({ url: jobs.url })
        .from(jobs)
        .where(and(eq(jobs.id, jobId), eq(jobs.ownerId, ctx.user.id)))
        .for("update");
      if (!current) throw new NotFoundError();
      if (current.url === url) return;
      // Only a new link can clash; an unchanged one stays (a duplicated job shares its original's link).
      if (url) {
        const [clash] = await tx
          .select({ id: jobs.id })
          .from(jobs)
          .where(
            and(eq(jobs.ownerId, ctx.user.id), inArray(jobs.canonicalUrl, urlAliases(canonical)), ne(jobs.id, jobId)),
          )
          .limit(1);
        if (clash) throw ValidationError.of("url", DUPLICATE_URL);
      }
      await tx
        .update(jobs)
        .set({
          url,
          canonicalUrl: canonical,
          listingCheckedAt: null,
          listingUnavailableAt: null,
          listingCheckError: "",
        })
        .where(eq(jobs.id, jobId));
      const unfinished = and(eq(jobImports.jobId, jobId), ne(jobImports.state, "complete"));
      if (url) {
        const restarted = await tx
          .update(jobImports)
          .set({ state: "pending", error: "", attempts: 0 })
          .where(unfinished)
          .returning({ id: jobImports.id });
        refetch = restarted.length > 0;
      } else await tx.delete(jobImports).where(unfinished);
    });
  } catch (error) {
    // Two concurrent edits to the same link: the unique index decides, the message is the same.
    if ((error as { code?: string }).code === "23505") throw ValidationError.of("url", DUPLICATE_URL);
    throw error;
  }
  if (refetch) await enqueueFetch(jobId);
}

/** Retries a failed fetch; a double submit cannot start two. Returns whether a retry was queued. */
export async function retryImport(ctx: Ctx, jobId: number): Promise<boolean> {
  const [owned] = await ctx.db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.id, jobId), eq(jobs.ownerId, ctx.user.id)));
  if (!owned) throw new NotFoundError();
  const retried = await ctx.db
    .update(jobImports)
    .set({ state: "pending", error: "" })
    .where(and(eq(jobImports.jobId, jobId), eq(jobImports.state, "failed")))
    .returning({ id: jobImports.id });
  if (retried.length) await enqueueFetch(jobId);
  return retried.length > 0;
}

export interface Preview {
  title?: string;
  company?: string;
  location?: string;
  remoteType?: string;
  text: string;
  structuredData: unknown[] | null;
}

/** Fetches and parses a listing to prefill the new-job form; saves nothing. Errors are on `url`. */
export async function previewListing(_ctx: Ctx, rawUrl: string): Promise<Preview> {
  const url = rawUrl.trim();
  if (!url) throw ValidationError.of("url", MESSAGES.required);
  if (url.length > 2000) throw ValidationError.of("url", MESSAGES.maxLength(2000, url.length));
  checkUrl(url);
  let page;
  try {
    page = await fetchPage(url, fetchSettings.options);
  } catch (error) {
    if (error instanceof FetchError) throw ValidationError.of("url", error.message);
    throw error;
  }
  const preview: Preview = { text: page.text, structuredData: page.structuredData };
  try {
    const fields = parse(page.pageTitle, page.text, page.structuredData);
    if (fields.title) preview.title = fields.title;
    if (fields.company) preview.company = fields.company;
    if (fields.location) preview.location = fields.location;
    if (fields.remoteType) preview.remoteType = fields.remoteType;
  } catch {
    // A bad JSON-LD block still leaves the page text to review.
  }
  return preview;
}
