// The listing's recovery writes on the job page: paste the ad's text when the fetch fails or
// needs a login ("Anzeigentext einfügen"), and retry a failed fetch. Parsing runs in the worker (intake's tasks).
import { and, desc, eq } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { jobImports, jobSnapshots, jobs } from "../../db/schema/index.ts";
import { NotFoundError, parse, ValidationError } from "../../errors.ts";
import { limit } from "../../limits.ts";
import { captureInput } from "../../../schemas/job.ts";
import { retryImport } from "./intake.ts";
import { addSnapshot, captureHash } from "./snapshots.ts";
import { enqueueParse } from "./tasks.ts";

export const CAPTURED = "Anzeigentext gespeichert. Die Analyse folgt im Hintergrund.";
export const TOO_MANY_SNAPSHOTS = "Schon zu viele Fassungen dieser Anzeige gespeichert.";
export const RETRYING = "Der Abruf wird erneut versucht.";
export const NOTHING_TO_RETRY = "Kein fehlgeschlagener Abruf zum Wiederholen vorhanden.";

/**
 * Saves pasted ad text as a snapshot (source `paste`, page title = the job's title) and ends any fetch. Repeating the
 * latest text is accepted without storing it again; past SNAPSHOTS_PER_JOB the paste is refused.
 */
export async function captureText(ctx: Ctx, jobId: number, input: unknown): Promise<{ notice: string }> {
  const { text } = parse(captureInput, input);
  const stored = await ctx.db.transaction(async (tx) => {
    const [job] = await tx
      .select({ title: jobs.title })
      .from(jobs)
      .where(and(eq(jobs.id, jobId), eq(jobs.ownerId, ctx.user.id)))
      .for("update");
    if (!job) throw new NotFoundError();
    const [latest] = await tx
      .select({ rawText: jobSnapshots.rawText, structuredData: jobSnapshots.structuredData })
      .from(jobSnapshots)
      .where(eq(jobSnapshots.jobId, jobId))
      .orderBy(desc(jobSnapshots.capturedAt), desc(jobSnapshots.id))
      .limit(1);
    const cut = Array.from(text).slice(0, limit("CAPTURE_TEXT")).join("");
    if (latest && captureHash(latest.rawText, latest.structuredData) === captureHash(cut, null)) return false;
    const snapshot = await addSnapshot(tx, jobId, {
      source: "paste",
      sourceUrl: "",
      pageTitle: job.title,
      rawText: text,
      structuredData: null,
    });
    if (snapshot === null) throw ValidationError.of("text", TOO_MANY_SNAPSHOTS);
    await tx.update(jobImports).set({ state: "complete", error: "" }).where(eq(jobImports.jobId, jobId));
    return true;
  });
  if (stored) await enqueueParse(jobId);
  return { notice: CAPTURED };
}

/** "Erneut versuchen" after a failed fetch; only a failed one, so a double click cannot start two. */
export async function retryFetch(ctx: Ctx, jobId: number): Promise<{ notice: string }> {
  if (!(await retryImport(ctx, jobId))) throw ValidationError.of("__all__", NOTHING_TO_RETRY);
  return { notice: RETRYING };
}
