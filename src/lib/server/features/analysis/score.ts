// The Passung on the job row (`jobs.fit_score`): have / total over the required requirements, as
// the job page counts them, stored whenever its inputs change (requirements, the fit, the profile's skills or
// material) so Start sorts and filters in SQL.
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { analysisResults, jobAnalysis, jobs, type FitData } from "../../db/schema/index.ts";
import { notify } from "../../live/notify.ts";
import { material, type Material } from "./material.ts";
import { currentRequirements, fitFingerprint, type RequirementsRow } from "./requirements.ts";
import { fitScore, fitVerdict, requirementNames, skillGroups, type FitVerdict } from "./rules.ts";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface JobFit {
  jobId: number;
  status: string;
  verdict: FitVerdict | null;
}

/** The verdict of every job of `userId` (or only `jobId`), as the job page shows it. Four queries. */
export async function jobFits(db: Db | Tx, userId: number, jobId?: number): Promise<JobFit[]> {
  const owned = jobId === undefined ? eq(jobs.ownerId, userId) : and(eq(jobs.ownerId, userId), eq(jobs.id, jobId));
  // One after the other: `db` may be a transaction (one connection).
  const rows = await db
    .select({ id: jobs.id, status: jobs.status, description: jobAnalysis.description })
    .from(jobs)
    .leftJoin(jobAnalysis, eq(jobAnalysis.jobId, jobs.id))
    .where(owned);
  const resultRows = await db
    .select()
    .from(analysisResults)
    .innerJoin(jobs, eq(jobs.id, analysisResults.jobId))
    .where(and(owned, inArray(analysisResults.kind, ["requirements", "fit"])));
  const owner = await material(db as Db, userId, { withCv: false });
  const byJob = new Map<number, Partial<Record<string, (typeof resultRows)[number]["analysis_results"]>>>();
  for (const { analysis_results: row } of resultRows)
    byJob.set(row.jobId, { ...byJob.get(row.jobId), [row.kind]: row });
  return rows.map((row) => {
    const stored = byJob.get(row.id) ?? {};
    return { jobId: row.id, status: row.status, verdict: verdictOf(row.description, stored, owner) };
  });
}

/** What a verdict reads of the fit result. */
export interface FitRow {
  status: string;
  inputFingerprint: string;
  data: unknown;
}

/**
 * A job's verdict from what was read: the ad's description (null before the first analysis), its requirements and
 * fit results, and the owner's skills and material fingerprint.
 */
export function verdictOf(
  description: string | null,
  stored: { requirements?: RequirementsRow; fit?: FitRow },
  owner: Pick<Material, "skills" | "fingerprint">,
): FitVerdict | null {
  const requirements = currentRequirements(stored.requirements, description ?? "");
  const fit = stored.fit;
  const current =
    fit?.status === "ready" &&
    fit.inputFingerprint === fitFingerprint(requirementNames(requirements), owner.fingerprint);
  return fitVerdict(skillGroups(requirements, owner.skills, current ? (fit.data as FitData).items : null));
}

/**
 * Recomputes `jobs.fit_score` of one job (`jobId`) or of all jobs of a user (`userId`, after a profile change) and
 * writes the ones that changed. Not a change by the user: `updated_at` stays. Start hears about it.
 */
export async function refreshFitScores(db: Db | Tx, scope: { jobId: number } | { userId: number }): Promise<number> {
  let userId: number;
  if ("userId" in scope) userId = scope.userId;
  else {
    const [job] = await db.select({ ownerId: jobs.ownerId }).from(jobs).where(eq(jobs.id, scope.jobId));
    if (!job) return 0;
    userId = job.ownerId;
  }
  const fits = await jobFits(db, userId, "jobId" in scope ? scope.jobId : undefined);
  if (!fits.length) return 0;
  const values = sql.join(
    fits.map(({ jobId, verdict }) => sql`(${jobId}::bigint, ${fitScore(verdict)}::real)`),
    sql`, `,
  );
  const changed = await db.execute(sql`
    update ${jobs} set fit_score = score.value, updated_at = ${jobs.updatedAt}
    from (values ${values}) as score(id, value)
    where ${jobs.id} = score.id and ${jobs.fitScore} is distinct from score.value
    returning ${jobs.id}`);
  if (changed.rows.length) await notify(db, { userId, topic: "overview" });
  return changed.rows.length;
}
