// "Oft gefragt, fehlt im Profil":
// the skills the open applications ask for most often that the profile
// does not show yet, recomputed from the jobs' Passung on every read, no AI. "+ ins Profil" confirms the skill on a
// job that asks for it ("Erfülle ich"), so the current Profil-Abgleiche stay current.
import { and, desc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Ctx } from "../../context.ts";
import { analysisResults, jobAnalysis, jobs, type JobStatus } from "../../db/schema/index.ts";
import { parse, ValidationError } from "../../errors.ts";
import { skillFromJobsInput } from "../../../schemas/profile.ts";
import { confirmSkill } from "./fit.ts";
import { material, type Material } from "./material.ts";
import { casefold, normalized } from "./rules.ts";
import type { RequirementsRow } from "./requirements.ts";
import { verdictOf, type FitRow } from "./score.ts";

/** At most this many skills are listed. */
export const MAX_ASKED = 5;
export const SKILL_NOT_MISSING = "Dieser Skill fehlt nicht mehr. Bitte lade die Seite neu.";

/** A job of the user with what its Passung and the interest matches need; newest first. */
export interface JobWithFit {
  id: number;
  title: string;
  status: JobStatus;
  archived: boolean;
  /** The ad went offline (availability check). */
  unavailable: boolean;
  /** The analysed ad (HTML); null before the first analysis. */
  description: string | null;
  results: { requirements?: RequirementsRow; fit?: FitRow };
}

/** Every job of the user, newest first, with its ad text and its requirements and fit. One query. */
export async function jobsWithFit(ctx: Ctx): Promise<JobWithFit[]> {
  const requirements = alias(analysisResults, "requirements");
  const fit = alias(analysisResults, "fit");
  const rows = await ctx.db
    .select({
      id: jobs.id,
      title: jobs.title,
      status: jobs.status,
      archived: sql<boolean>`${jobs.archivedAt} is not null`,
      unavailable: sql<boolean>`${jobs.listingUnavailableAt} is not null`,
      description: jobAnalysis.description,
      requirements: {
        status: requirements.status,
        model: requirements.model,
        inputFingerprint: requirements.inputFingerprint,
        data: requirements.data,
      },
      fit: { status: fit.status, inputFingerprint: fit.inputFingerprint, data: fit.data },
    })
    .from(jobs)
    .leftJoin(jobAnalysis, eq(jobAnalysis.jobId, jobs.id))
    .leftJoin(requirements, and(eq(requirements.jobId, jobs.id), eq(requirements.kind, "requirements")))
    .leftJoin(fit, and(eq(fit.jobId, jobs.id), eq(fit.kind, "fit")))
    .where(eq(jobs.ownerId, ctx.user.id))
    .orderBy(desc(jobs.createdAt), desc(jobs.id));
  return rows.map(({ requirements, fit, ...job }) => ({
    ...job,
    results: { requirements: requirements ?? undefined, fit: fit ?? undefined },
  }));
}

/** A skill the open applications ask for and the profile lacks. */
export interface AskedSkill {
  name: string;
  key: string;
  /** Open applications that ask for it. */
  count: number;
  /** Open applications where it is missing: their Passung rises with it. */
  gain: number;
  /** Job id → the requirement's exact name there. */
  jobs: Map<number, string>;
}

/**
 * The top missing skills over the open saved and applied jobs with a Passung (not archived, ad online): most jobs
 * missing it first, then most jobs asking for it, then by name.
 */
export function askedSkills(list: JobWithFit[], owner: Pick<Material, "skills" | "fingerprint">): AskedSkill[] {
  const asked = new Map<string, Set<number>>();
  const missing = new Map<string, Map<number, string>>();
  const names = new Map<string, string>();
  for (const job of list) {
    if (job.archived || job.unavailable || (job.status !== "NEW" && job.status !== "APPLIED")) continue;
    const fit = verdictOf(job.description, job.results, owner);
    if (!fit) continue;
    for (const name of [...fit.have, ...fit.partial, ...fit.missing]) {
      const key = normalized(name);
      if (!asked.has(key)) asked.set(key, new Set());
      asked.get(key)!.add(job.id);
    }
    for (const name of fit.missing) {
      const key = normalized(name);
      if (!key) continue;
      if (!names.has(key)) names.set(key, name.trim());
      if (!missing.has(key)) missing.set(key, new Map());
      const jobsOf = missing.get(key)!;
      if (!jobsOf.has(job.id)) jobsOf.set(job.id, name);
    }
  }
  const byName = (key: string) => casefold(names.get(key)!);
  return [...missing.keys()]
    .sort(
      (a, b) =>
        missing.get(b)!.size - missing.get(a)!.size ||
        asked.get(b)!.size - asked.get(a)!.size ||
        (byName(a) < byName(b) ? -1 : byName(a) > byName(b) ? 1 : 0),
    )
    .slice(0, MAX_ASKED)
    .map((key) => ({
      name: names.get(key)!,
      key,
      count: asked.get(key)!.size,
      gain: missing.get(key)!.size,
      jobs: missing.get(key)!,
    }));
}

/**
 * "+ ins Profil" on an asked skill: confirms it on the
 * lowest-numbered job that misses it, under that job's spelling. Errors are the skills field's.
 */
export async function skillFromJobs(ctx: Ctx, input: unknown): Promise<{ notice: string }> {
  let name: string;
  let experienceId: number | undefined;
  try {
    ({ name, experienceId } = parse(skillFromJobsInput, input));
  } catch (error) {
    if (error instanceof ValidationError) throw new ValidationError({ skills: Object.values(error.fields).flat() });
    throw error;
  }
  const [list, owner] = await Promise.all([jobsWithFit(ctx), material(ctx.db, ctx.user.id, { withCv: false })]);
  const skill = askedSkills(list, owner).find((item) => item.key === normalized(name));
  if (!skill) throw ValidationError.of("skills", SKILL_NOT_MISSING);
  const jobId = Math.min(...skill.jobs.keys());
  try {
    await confirmSkill(ctx, jobId, { name: skill.jobs.get(jobId)! }, experienceId);
  } catch (error) {
    if (error instanceof ValidationError) throw new ValidationError({ skills: Object.values(error.fields).flat() });
    throw error;
  }
  return { notice: `„${name}“ steht jetzt in deinem Profil.` };
}
