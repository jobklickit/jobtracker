// The suggested next steps of an application.
// The job's writes call `syncSuggestions` inside their transaction after changing the job:
// once the job has an application date, the steps the owner wants exist (one per job and key), and the untouched
// ones follow a changed application date. A step the user changed, ticked off or deleted (dismissed) keeps its
// date and is never created again. Changing the profile's choices affects jobs saved afterwards only.
import { and, eq, sql } from "drizzle-orm";
import { jobActions, jobs, profiles } from "../../db/schema/index.ts";
import type { Tx } from "../../idempotency.ts";
import { DEFAULT_STEP_PREFERENCES, suggestedSteps } from "./rules.ts";

/** Creates the job's missing steps and moves the untouched ones to the current application date. */
export async function syncSuggestions(tx: Tx, jobId: number): Promise<void> {
  const [job] = await tx
    .select({
      ownerId: jobs.ownerId,
      applicationDate: jobs.applicationDate,
      followUpDays: profiles.followUpDays,
      detailedSteps: profiles.detailedSteps,
    })
    .from(jobs)
    .leftJoin(profiles, eq(profiles.userId, jobs.ownerId))
    .where(eq(jobs.id, jobId));
  if (!job?.applicationDate) return;
  const preferences =
    job.followUpDays === null || job.detailedSteps === null
      ? DEFAULT_STEP_PREFERENCES
      : { followUpDays: job.followUpDays, detailedSteps: job.detailedSteps };
  const steps = suggestedSteps(job.applicationDate, preferences);
  if (!steps.length) return;
  const untouched = and(
    eq(jobActions.modified, false),
    eq(jobActions.completed, false),
    eq(jobActions.dismissed, false),
    sql`${jobActions.dueDate} is distinct from excluded.due_date`,
  );
  await tx
    .insert(jobActions)
    .values(
      steps.map((step) => ({
        ownerId: job.ownerId,
        jobId,
        title: step.title,
        dueDate: step.dueDate,
        category: step.category,
        suggestionKey: step.key,
      })),
    )
    .onConflictDoUpdate({
      target: [jobActions.jobId, jobActions.suggestionKey],
      targetWhere: sql`${jobActions.suggestionKey} <> ''`,
      // A moved date reminds again.
      set: { dueDate: sql`excluded.due_date`, remindedAt: null },
      setWhere: untouched,
    });
}
