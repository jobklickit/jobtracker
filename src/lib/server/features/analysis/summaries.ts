// The ad as the digest ("Das Wichtigste") and the company brief ("Über <Firma>") read it:
// its cleaned HTML and plain text. Both are steps of the shared
// pipeline (pipeline.ts): a result row each, keyed tasks, stored failures.
import { and, eq } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import type { Db } from "../../db/client.ts";
import { jobAnalysis, jobs } from "../../db/schema/index.ts";
import { NotFoundError, ValidationError } from "../../errors.ts";
import { sanitizeDescription } from "../jobs/sanitize.ts";
import { plainText } from "./highlight.ts";
import { ResultError } from "./pipeline.ts";

export const NOT_ANALYSED = "Die Anzeige ist noch nicht ausgewertet.";
export const NO_DESCRIPTION = "Ohne Stellenbeschreibung gibt es nichts zusammenzufassen.";

/** What both summaries are built from. */
export interface Ad {
  title: string;
  company: string;
  /** Sanitised HTML: what the page shows, and what AI quotes are grounded in. */
  description: string;
  /** Its visible text, the AI's input and the fingerprint's. */
  text: string;
  /** "json-ld", "page-text" or "llm": the whole page's text is not summarised without a click. */
  descriptionSource: string;
}

async function read(db: Db, jobId: number, ownerId?: number): Promise<{ found: boolean; ad: Ad | null }> {
  const [row] = await db
    .select({
      title: jobs.title,
      company: jobs.company,
      description: jobAnalysis.description,
      descriptionSource: jobAnalysis.descriptionSource,
    })
    .from(jobs)
    .leftJoin(jobAnalysis, eq(jobAnalysis.jobId, jobs.id))
    .where(ownerId === undefined ? eq(jobs.id, jobId) : and(eq(jobs.id, jobId), eq(jobs.ownerId, ownerId)));
  if (!row) return { found: false, ad: null };
  if (row.description === null) return { found: true, ad: null };
  const description = sanitizeDescription(row.description);
  return {
    found: true,
    ad: {
      title: row.title,
      company: row.company,
      description,
      text: plainText(description),
      descriptionSource: row.descriptionSource ?? "",
    },
  };
}

/** The step's inputs (the worker, any owner). Throws ResultError when there is nothing to summarise. */
export async function adInputs(db: Db, jobId: number): Promise<Ad> {
  const { ad } = await read(db, jobId);
  if (!ad) throw new ResultError(NOT_ANALYSED);
  if (!ad.text) throw new ResultError(NO_DESCRIPTION);
  return ad;
}

/**
 * The signed-in user's ad before a request: NotFoundError for a missing or foreign job, ValidationError when there
 * is nothing to summarise (not stored: the old endpoint answered at once).
 */
export async function requestedAd(ctx: Ctx, jobId: number): Promise<Ad> {
  const { found, ad } = await read(ctx.db, jobId, ctx.user.id);
  if (!found) throw new NotFoundError();
  if (!ad) throw ValidationError.of("__all__", NOT_ANALYSED);
  if (!ad.text) throw ValidationError.of("__all__", NO_DESCRIPTION);
  return ad;
}
