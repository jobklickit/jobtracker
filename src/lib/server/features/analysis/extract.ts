// The AI reading of a captured page:
// result kind `requirements`. After a parse it runs for a fresh job when the parse left a gap
// (only a page-title guess, no description although the page has text, or a description without requirements) and
// the owner allows parsing AI; a match click runs it when the requirements are not the current extractor's. It fills
// what the parse missed (with JSON-LD present only what the publisher left empty) and stores the requirement lists;
// a description without requirements makes it read the whole captured page for them, once.
// User edits of title, company and location are never overwritten.
import { and, eq, sql } from "drizzle-orm";
import type { z } from "zod";
import { getDb, type Db } from "../../db/client.ts";
import { jobAnalysis, jobs, type RequirementsData } from "../../db/schema/index.ts";
import { extract, type JobFields } from "../../ai/tasks/extract.ts";
import { jobPlace } from "../jobs/commute.ts";
import { enqueueJobGeocode } from "../jobs/geo.ts";
import { latestSnapshot } from "../jobs/snapshots.ts";
import { plainText } from "./highlight.ts";
import { defineStep, listingSettled, ResultError, settle, results, type Tx } from "./pipeline.ts";
import { aiRequirementsFingerprint, currentRequirements, type RequirementsRow } from "./requirements.ts";
import { refreshFitScores } from "./score.ts";

export const NO_TEXT = "Füge zuerst einen Anzeigentext unter Quellen hinzu.";
export const NOT_ANALYSED = "Die Anzeige ist noch nicht ausgewertet.";
export const EXTRACT_FAILED = "Der Abgleich ist fehlgeschlagen. Bitte versuche es erneut.";

type Analysis = typeof jobAnalysis.$inferSelect;

export interface ExtractInputs {
  jobId: number;
  analysis: Analysis;
  snapshot: { id: number; sourceUrl: string; pageTitle: string; rawText: string };
  requirements: RequirementsRow | undefined;
}

/** The parse left a gap the AI can fill. */
export function needsExtraction(input: Pick<ExtractInputs, "analysis" | "snapshot" | "requirements">): boolean {
  const { analysis, snapshot } = input;
  return (
    analysis.source === "page-title" ||
    (!analysis.description && snapshot.rawText.trim() !== "") ||
    (analysis.description !== "" && !currentRequirements(input.requirements, analysis.description))
  );
}

/** The text the AI reads: the whole captured page while there is no extracted description, else the description. */
export function extractionText(input: Pick<ExtractInputs, "analysis" | "snapshot">): string {
  const pageText = input.analysis.descriptionSource === "page-text";
  return pageText || !input.analysis.description ? input.snapshot.rawText : plainText(input.analysis.description);
}

const cut = (value: string, max: number) => Array.from(plainText(value)).slice(0, max).join("");
const REMOTE = new Set(["remote", "hybrid", "onsite"]);
/** numeric(12, 2) holds less than 10^10. */
const salary = (value: number | null) =>
  value !== null && Number.isFinite(value) && Math.abs(value) < 1e10 ? String(Math.round(value * 100) / 100) : null;

type Fields = Pick<
  Analysis,
  | "title"
  | "company"
  | "location"
  | "description"
  | "employmentType"
  | "remoteType"
  | "salaryMin"
  | "salaryMax"
  | "salaryCurrency"
>;

/**
 * The analysis after the AI's reading: with JSON-LD only what the publisher left empty, and the
 * description where the parse only had the page text. Plain text within the column limits.
 */
export function merge(analysis: Analysis, output: z.output<typeof JobFields>): Fields & { described: boolean } {
  const pageText = analysis.descriptionSource === "page-text";
  const offered: Partial<Fields> = {
    title: cut(output.title, 500),
    company: cut(output.company, 300),
    location: cut(output.location, 300),
    description: output.description.trim(),
    employmentType: cut(output.employment_type, 100),
    remoteType: REMOTE.has(output.remote_type.trim().toLowerCase()) ? output.remote_type.trim().toLowerCase() : "",
    salaryMin: salary(output.salary_min),
    salaryMax: salary(output.salary_max),
    salaryCurrency: cut(output.salary_currency, 3).toUpperCase(),
  };
  const merged: Fields = {
    title: analysis.title,
    company: analysis.company,
    location: analysis.location,
    description: analysis.description,
    employmentType: analysis.employmentType,
    remoteType: analysis.remoteType,
    salaryMin: analysis.salaryMin,
    salaryMax: analysis.salaryMax,
    salaryCurrency: analysis.salaryCurrency,
  };
  let described = false;
  for (const key of Object.keys(offered) as (keyof Fields)[]) {
    const value = offered[key];
    if (value === "" || value === null || value === undefined) continue;
    // Enrich incomplete structured data without replacing facts the publisher provided.
    const open = merged[key] === "" || merged[key] === null || (key === "description" && pageText);
    if (analysis.source === "json-ld" && !open) continue;
    (merged as Record<string, unknown>)[key] = value;
    if (key === "description") described = true;
  }
  return { ...merged, described };
}

const FILLED = ["title", "company", "location"] as const;

export const extractStep = defineStep<"requirements", ExtractInputs>({
  kind: "requirements",
  action: "extract",
  preference: "aiParsing",
  failed: EXTRACT_FAILED,
  // A failed refresh keeps the publisher's (or earlier) requirements shown.
  failureKeepsData: true,

  async inputs(db: Db, jobId: number): Promise<ExtractInputs> {
    const [analysis] = await db.select().from(jobAnalysis).where(eq(jobAnalysis.jobId, jobId));
    const snapshot = await latestSnapshot(db, jobId);
    if (!snapshot) throw new ResultError(NO_TEXT);
    if (!analysis || analysis.status === "pending" || analysis.snapshotId !== snapshot.id)
      throw new ResultError(NOT_ANALYSED);
    if (!extractionText({ analysis, snapshot }).trim()) throw new ResultError(NO_TEXT);
    return { jobId, analysis, snapshot, requirements: (await results(db, jobId)).requirements };
  },

  fingerprint: (input) => aiRequirementsFingerprint(input.analysis.description),
  automatic: needsExtraction,

  async build(ctx, input, request) {
    const text = extractionText(input);
    const { rawText } = input.snapshot;
    const { output, model } = await extract(ctx, {
      jobId: input.jobId,
      url: input.snapshot.sourceUrl,
      pageTitle: input.snapshot.pageTitle,
      text,
      pageText: text === rawText ? "" : rawText,
      automatic: request.automatic ?? false,
    });
    const fields = merge(input.analysis, output);
    const data: RequirementsData = { required: output.required_skills, optional: output.optional_skills };
    return {
      data,
      model,
      fingerprint: aiRequirementsFingerprint(fields.description),
      apply: (tx) => applyExtraction(tx, input.analysis, fields, model),
    };
  },

  async after(jobId) {
    const db = getDb();
    await refreshFitScores(db, { jobId });
    const [job] = await db
      .select({ ownerId: jobs.ownerId, company: jobs.company, location: jobs.location, geocodedFor: jobs.geocodedFor })
      .from(jobs)
      .where(eq(jobs.id, jobId));
    if (!job) return;
    if (jobPlace(job) && jobPlace(job) !== job.geocodedFor) await enqueueJobGeocode(jobId);
    // An ad without requirements has no fit to request: that request ends without a message.
    const rows = await results(db, jobId);
    const [analysis] = await db
      .select({ description: jobAnalysis.description })
      .from(jobAnalysis)
      .where(eq(jobAnalysis.jobId, jobId));
    const requirements = currentRequirements(rows.requirements, analysis?.description ?? "");
    if (!requirements?.required.length && !requirements?.optional.length) await settle(db, job.ownerId, jobId, ["fit"]);
    await listingSettled(jobId, { except: ["requirements"] });
  },
});

/**
 * Writes the AI's fields to the analysis and fills the job's blank or untouched title, company and location. False
 * (result dropped) when a newer parse replaced the analysis the AI read.
 */
async function applyExtraction(
  tx: Tx,
  read: Analysis,
  fields: Fields & { described: boolean },
  model: string,
): Promise<boolean> {
  const [job] = await tx.select().from(jobs).where(eq(jobs.id, read.jobId)).for("update");
  const [current] = await tx.select().from(jobAnalysis).where(eq(jobAnalysis.jobId, read.jobId));
  if (!job || !current || current.inputFingerprint !== read.inputFingerprint || current.status === "pending")
    return false;
  const { described, ...values } = fields;
  await tx
    .update(jobAnalysis)
    .set({
      ...values,
      source: "llm",
      ...(described ? { descriptionSource: "llm" } : {}),
      llmModel: model.slice(0, 260),
      updatedAt: new Date(),
    })
    .where(and(eq(jobAnalysis.jobId, read.jobId), eq(jobAnalysis.inputFingerprint, read.inputFingerprint)));
  const fill: Partial<Record<(typeof FILLED)[number], string>> = {};
  for (const key of FILLED) {
    const value = fields[key];
    const untouched = !job[key] || job[key] === current[key];
    if (value && untouched && job[key] !== value) fill[key] = value;
  }
  // A background result: updated_at ("the user changed the job") stays.
  if (Object.keys(fill).length)
    await tx
      .update(jobs)
      .set({ ...fill, updatedAt: sql`${jobs.updatedAt}` })
      .where(eq(jobs.id, read.jobId));
  return true;
}
