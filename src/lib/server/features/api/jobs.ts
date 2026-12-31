// The public API's jobs: the user's saved jobs in the shape the browser
// extension and scripts read, saving one (capture, link or manual), changing its fields and status, deleting it.
// Owner scoping happens here: someone else's job is a NotFoundError.
//
// For the MCP agent: `captureJob` is the API's save (the MCP tool `save_job` has its own mode rules, see tools.ts).
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { analysisResults, jobAnalysis, jobImports, jobs, type JobStatus } from "../../db/schema/index.ts";
import { env } from "../../env.ts";
import { NotFoundError } from "../../errors.ts";
import { drfDateTime, pyFloat, type PyFloat } from "../../http/drf.ts";
import { syncSuggestions } from "../planner/suggestions.ts";
import { enqueueJobGeocode } from "../jobs/geo.ts";
import { deleteJob } from "../jobs/header.ts";
import { saveJob, type SaveMode } from "../jobs/intake.ts";
import { PARSER_VERSION } from "../jobs/parser.ts";
import { berlinToday, statusChange } from "../jobs/rules.ts";
import type { Source } from "../jobs/snapshots.ts";

type JobRow = typeof jobs.$inferSelect;

/** One job as the API answers it, field for field and in that order. */
export interface ApiJob {
  id: number;
  owner: number;
  url: string;
  canonical_url: string;
  title: string;
  company: string;
  location: string;
  status: JobStatus;
  application_date: string | null;
  lat: PyFloat | null;
  lon: PyFloat | null;
  geocoded_for: string;
  created_at: string | null;
  updated_at: string | null;
  latest_analysis: Record<string, unknown> | null;
  import_task: { state: string; attempts: number; error: string } | null;
  page_url: string;
}

/** The app's page of a job (the API's `page_url`; `url` is the listing). */
export const jobPageUrl = (id: number) => `${env.appSiteUrl}/jobs/${id}`;

// The analysis_data each result used to be stored under, with the version the old code wrote into it.
const RESULT_KEYS = {
  digest: ["digest", 2],
  company_brief: ["company", 1],
  fit: ["fit", 1],
  wish_fit: ["wishes", 1],
} as const;

/**
 * The old `latest_analysis` from the one analysis row a job has now (one analysis per job). `id` is the
 * job's id, `created_at` the analysis' last change; analysis_data is rebuilt from the parsed fields and the results.
 */
function latestAnalysis(
  row: typeof jobAnalysis.$inferSelect | undefined,
  results: (typeof analysisResults.$inferSelect)[],
): Record<string, unknown> | null {
  // A row that was never parsed (a capture waiting for its first parse) is no analysis yet.
  if (!row || !row.inputFingerprint) return null;
  const data: Record<string, unknown> = {
    source: row.source,
    description_source: row.descriptionSource,
    date_posted: row.datePosted,
    valid_through: row.validThrough,
    contract_term: row.contractTerm,
  };
  const byKind = new Map(results.map((result) => [result.kind, result]));
  const requirements = byKind.get("requirements");
  if (requirements?.status === "ready" && requirements.data) {
    const { required, optional } = requirements.data as { required: unknown[]; optional: unknown[] };
    Object.assign(data, { required_skills: required, optional_skills: optional });
  }
  if (row.llmModel) data.llm_model = row.llmModel;
  for (const [kind, [key, version]] of Object.entries(RESULT_KEYS)) {
    const result = byKind.get(kind as keyof typeof RESULT_KEYS);
    if (result?.status === "ready" && result.data) data[key] = { version, ...(result.data as object) };
    else if (result?.status === "failed") data[key] = { version, error: result.error };
  }
  const version = /^v(\d+):/.exec(row.inputFingerprint)?.[1];
  return {
    id: row.jobId,
    parser_version: version ? Number(version) : PARSER_VERSION,
    title: row.title,
    company: row.company,
    location: row.location,
    description: row.description,
    employment_type: row.employmentType,
    remote_type: row.remoteType,
    salary_min: row.salaryMin,
    salary_max: row.salaryMax,
    salary_currency: row.salaryCurrency,
    analysis_data: data,
    error: row.error,
    created_at: drfDateTime(row.updatedAt),
  };
}

async function serialize(ctx: Ctx, rows: JobRow[]): Promise<ApiJob[]> {
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const [analyses, results, imports] = await Promise.all([
    ctx.db.select().from(jobAnalysis).where(inArray(jobAnalysis.jobId, ids)),
    ctx.db.select().from(analysisResults).where(inArray(analysisResults.jobId, ids)),
    ctx.db.select().from(jobImports).where(inArray(jobImports.jobId, ids)),
  ]);
  const analysisOf = new Map(analyses.map((row) => [row.jobId, row]));
  const importOf = new Map(imports.map((row) => [row.jobId, row]));
  return rows.map((job) => {
    const task = importOf.get(job.id);
    return {
      id: job.id,
      owner: job.ownerId,
      url: job.url,
      canonical_url: job.canonicalUrl,
      title: job.title,
      company: job.company,
      location: job.location,
      status: job.status,
      application_date: job.applicationDate,
      lat: pyFloat(job.lat),
      lon: pyFloat(job.lon),
      geocoded_for: job.geocodedFor,
      created_at: drfDateTime(job.createdAt),
      updated_at: drfDateTime(job.updatedAt),
      latest_analysis: latestAnalysis(
        analysisOf.get(job.id),
        results.filter((result) => result.jobId === job.id),
      ),
      import_task: task ? { state: task.state, attempts: task.attempts, error: task.error } : null,
      page_url: jobPageUrl(job.id),
    };
  });
}

/** `GET /api/v1/jobs`: every saved job of the user (archived ones too), newest first, without paging. */
export async function listApiJobs(ctx: Ctx): Promise<ApiJob[]> {
  const rows = await ctx.db
    .select()
    .from(jobs)
    .where(eq(jobs.ownerId, ctx.user.id))
    .orderBy(desc(jobs.createdAt), desc(jobs.id));
  return serialize(ctx, rows);
}

/** `GET /api/v1/jobs/{id}`. */
export async function apiJob(ctx: Ctx, id: number): Promise<ApiJob> {
  const rows = await ctx.db
    .select()
    .from(jobs)
    .where(and(eq(jobs.id, id), eq(jobs.ownerId, ctx.user.id)));
  if (!rows.length) throw new NotFoundError();
  return (await serialize(ctx, rows))[0]!;
}

/** What `POST /api/v1/jobs` saves, validated. */
export interface Capture {
  mode: SaveMode;
  url: string;
  pageTitle: string;
  capturedAt: Date;
  text: string;
  structuredData: unknown;
  title: string;
  company: string;
  location: string;
  status: JobStatus;
}

const SOURCES: Record<SaveMode, Source> = { capture: "extension", link: "link", manual: "manual" };

/**
 * `POST /api/v1/jobs`: saves the job (intake's `saveJob`: a capture keeps its text, a link is fetched in the background,
 * a known link returns the saved job with a new capture). Returns the job and whether it is new.
 */
export async function captureJob(ctx: Ctx, input: Capture): Promise<{ job: ApiJob; created: boolean }> {
  const saved = await saveJob(ctx, {
    mode: input.mode,
    source: SOURCES[input.mode],
    url: input.url,
    text: input.text,
    structuredData: input.structuredData,
    pageTitle: input.pageTitle,
    capturedAt: input.capturedAt,
    title: input.title,
    company: input.company,
    location: input.location,
    status: input.status,
  });
  return { job: await apiJob(ctx, saved.id), created: saved.created };
}

/** The fields `PATCH`/`PUT /api/v1/jobs/{id}` may change; absent ones stay. */
export interface JobChanges {
  title?: string;
  company?: string;
  location?: string;
  status?: JobStatus;
  application_date?: string | null;
}

/**
 * Changes a job's fields like the old model save: a new status applies the date rules (an explicitly sent application
 * date is kept), `updated_at` always moves, the suggested next steps follow, a new place is looked up on the map.
 */
export async function updateApiJob(ctx: Ctx, id: number, changes: JobChanges): Promise<ApiJob> {
  const moved = await ctx.db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.id, id), eq(jobs.ownerId, ctx.user.id)))
      .for("update");
    if (!job) throw new NotFoundError();
    const change: Partial<typeof jobs.$inferInsert> = { updatedAt: new Date() };
    if (changes.title !== undefined) change.title = changes.title;
    if (changes.company !== undefined) change.company = changes.company;
    if (changes.location !== undefined) change.location = changes.location;
    if (changes.application_date !== undefined) change.applicationDate = changes.application_date;
    if (changes.status !== undefined) {
      const applicationDate = changes.application_date !== undefined ? changes.application_date : job.applicationDate;
      Object.assign(change, statusChange({ ...job, applicationDate }, changes.status, berlinToday()));
    }
    await tx.update(jobs).set(change).where(eq(jobs.id, id));
    await syncSuggestions(tx, id);
    return (change.company ?? job.company) !== job.company || (change.location ?? job.location) !== job.location;
  });
  if (moved) await enqueueJobGeocode(id);
  return apiJob(ctx, id);
}

/** `DELETE /api/v1/jobs/{id}`: the job with everything attached. */
export function deleteApiJob(ctx: Ctx, id: number): Promise<void> {
  return deleteJob(ctx, id);
}
