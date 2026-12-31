// Start's three cards: "Als Nächstes", "Diese Woche" and "Für dich
// erledigt", and their operations: the weekly goal, ticking off old tasks, marking follow-ups as done, archiving
// offline ads, and each one's "Rückgängig". The cards are computed from Start's list (`overview`) plus four
// queries, none per job; the profile query also brings the search agents' waiting suggestions. Everything is owner-scoped; ids of other users' rows are ignored, and an operation that
// reaches none of the user's rows is refused.
import { and, eq, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { coverLetters, jobActions, jobs, profiles, suggestions, users } from "../../db/schema/index.ts";
import { parse, ValidationError } from "../../errors.ts";
import type { Tx } from "../../idempotency.ts";
import { idsDone, jobIds, NO_JOB_SELECTED, NO_TASK_SELECTED, weeklyGoal } from "../../../schemas/planner.ts";
import { profileSkills, suggestionCheck } from "../finder/match.ts";
import type { Overview } from "../jobs/overview.ts";
import { cancelJobTasks } from "../../queue/boss.ts";
import { endRequests } from "../analysis/pipeline.ts";
import { berlinDate } from "../jobs/rules.ts";
import { daysBetween } from "../jobs/overview.ts";
import { taskOrder } from "./queries.ts";
import {
  nextItems,
  STEPS,
  staleTasks,
  weekly,
  type CardJob,
  type NextItem,
  type StaleReason,
  type Weekly,
} from "./rules.ts";

/** `profiles.weekly_goal` for a user without a profile row (the column default). */
export const WEEKLY_GOAL = 3;
/** The newest agent suggestions checked for "Am besten". */
export const SUGGESTIONS_RATED = 50;

export interface NewSuggestions {
  count: number;
  best: { company: string; fit: number } | null;
}

/** Python's `round`: halves to the even neighbour, so 2.5 is 2. */
function roundHalfEven(value: number): number {
  const rounded = Math.round(value);
  return Math.abs(value % 1) === 0.5 && rounded % 2 !== 0 ? rounded - 1 : rounded;
}

/** Old `new_suggestions`: the best fit by x/8 among the newest, ties to more matched skills; none without skills named. */
export function newSuggestions(
  profile: { skills: string[]; wantedJobTypes: string[]; wantedFields: string[]; excludedKeywords: string[] },
  count: number,
  newest: readonly { title: string; company: string; snippet: string; adText: string }[],
): NewSuggestions {
  if (!count) return { count: 0, best: null };
  const skills = profileSkills(profile.skills);
  let best: { company: string; fit: number; have: number } | null = null;
  for (const suggestion of newest) {
    const check = suggestionCheck(profile, suggestion, skills);
    const named = check.have.length + check.missing.length;
    if (!named) continue; // nothing to judge: no "x von 8"
    const fit = roundHalfEven((check.have.length / named) * 8);
    if (!best || fit > best.fit || (fit === best.fit && check.have.length > best.have))
      best = { company: suggestion.company || suggestion.title, fit, have: check.have.length };
  }
  return { count, best: best && { company: best.company, fit: best.fit } };
}
const FOLLOW_UP_STEP = STEPS.find((step) => step.key === "followup")!;

export interface StartCards {
  next: NextItem[];
  weekly: Weekly;
  feed: {
    /** Applications long without an answer, longest first. */
    followUp: { jobId: number; company: string; title: string; days: number }[];
    /** Saved jobs, not applied for, whose ad went offline: longest gone first. */
    offline: { jobId: number; company: string; title: string; days: number }[];
    /** Open tasks of rejected or archived applications: all ids, the first few by name. */
    tasks: { ids: number[]; items: { id: number; title: string; company: string; reason: StaleReason }[] };
    /** What the search agents found and the user hasn't looked through, and the best fit among the newest. */
    suggestions: NewSuggestions;
  };
}

/** The cards for Start; `overview` is Start's list of the same request. */
export async function startCards(ctx: Ctx, overview: Overview): Promise<StartCards> {
  const owner = ctx.user.id;
  const today = overview.today;
  const [tasks, drafts, [profile], gone] = await Promise.all([
    // Open tasks due by today (Als Nächstes) or of closed and archived jobs (the feed's old tasks).
    ctx.db
      .select({
        id: jobActions.id,
        jobId: jobActions.jobId,
        title: jobActions.title,
        dueDate: jobActions.dueDate,
        suggestionKey: jobActions.suggestionKey,
        modified: jobActions.modified,
        completed: jobActions.completed,
        dismissed: jobActions.dismissed,
        withdrawn: jobs.withdrawn,
      })
      .from(jobActions)
      .innerJoin(jobs, eq(jobs.id, jobActions.jobId))
      .where(
        and(
          eq(jobActions.ownerId, owner),
          eq(jobs.ownerId, owner),
          eq(jobActions.completed, false),
          eq(jobActions.dismissed, false),
          or(lte(jobActions.dueDate, today), eq(jobs.status, "REJECTED"), isNotNull(jobs.archivedAt)),
        ),
      )
      .orderBy(...taskOrder),
    // Documents with text of saved jobs: the drafts to finish (their text is not read).
    ctx.db
      .select({
        id: coverLetters.id,
        jobId: coverLetters.jobId,
        kind: coverLetters.kind,
        title: coverLetters.title,
        outline: coverLetters.outline,
        updatedAt: coverLetters.updatedAt,
      })
      .from(coverLetters)
      .innerJoin(jobs, eq(jobs.id, coverLetters.jobId))
      .where(and(eq(jobs.ownerId, owner), eq(jobs.status, "NEW"), ne(coverLetters.text, "")))
      .orderBy(sql`${jobs.createdAt} desc`, coverLetters.id),
    // The profile (weekly goal, skills and wishes for the fit) and the agents' waiting suggestions: count and newest.
    ctx.db
      .select({
        weeklyGoal: profiles.weeklyGoal,
        skills: profiles.skills,
        wantedJobTypes: profiles.wantedJobTypes,
        wantedFields: profiles.wantedFields,
        excludedKeywords: profiles.excludedKeywords,
        waiting: sql<number>`(select count(*) from ${suggestions} where ${waitingFor(owner)})`.mapWith(Number),
        newest: sql<{ title: string; company: string; snippet: string; ad_text: string }[]>`(
          select coalesce(jsonb_agg(to_jsonb(s) order by s.found_at desc, s.id), '[]'::jsonb)
          from (
            select ${suggestions.id} as id, ${suggestions.foundAt} as found_at, ${suggestions.title} as title,
              ${suggestions.company} as company, ${suggestions.snippet} as snippet, ${suggestions.adText} as ad_text
            from ${suggestions} where ${waitingFor(owner)}
            order by ${suggestions.foundAt} desc, ${suggestions.id} limit ${SUGGESTIONS_RATED}
          ) s)`,
      })
      .from(users)
      .leftJoin(profiles, eq(profiles.userId, users.id))
      .where(eq(users.id, owner)),
    ctx.db
      .select({ id: jobs.id, since: jobs.listingUnavailableAt })
      .from(jobs)
      .where(
        and(
          eq(jobs.ownerId, owner),
          eq(jobs.status, "NEW"), // never suggest archiving an application (`missed`)
          isNotNull(jobs.listingUnavailableAt),
          isNull(jobs.archivedAt),
        ),
      )
      .orderBy(jobs.listingUnavailableAt, jobs.id),
  ]);

  // Closed by the user: known for every job the tasks query reached, which are the ones the feed lists.
  const withdrawn = new Map(tasks.map((task) => [task.jobId, task.withdrawn]));
  const cardJobs: CardJob[] = overview.jobs.map((job) => ({
    id: job.id,
    title: job.title,
    company: job.company,
    status: job.status,
    archived: job.archived,
    offline: job.offline,
    applicationDate: job.applicationDate,
    fit: job.fit,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    // The list's progress line names the deadline when it is the most pressing fact; for a saved job in play it
    // always is (follow-ups need an application, missed and archived jobs are out of play).
    deadlineDays: job.progress.kind === "deadline" ? job.progress.days : null,
  }));
  const byId = new Map(overview.jobs.map((job) => [job.id, job]));
  const cardTasks = tasks.map((task) => ({ ...task, jobId: task.jobId! }));

  return {
    next: nextItems(cardJobs, cardTasks, drafts, today),
    weekly: weekly(cardJobs, profile?.weeklyGoal ?? WEEKLY_GOAL, today),
    feed: {
      followUp: overview.jobs
        .flatMap((job) =>
          job.progress.kind === "followUp" && job.applicationDate
            ? [
                {
                  jobId: job.id,
                  company: job.company,
                  title: job.title,
                  days: job.progress.days,
                  applied: job.applicationDate,
                },
              ]
            : [],
        )
        .sort((a, b) => a.applied.localeCompare(b.applied))
        .map(({ jobId, company, title, days }) => ({ jobId, company, title, days })),
      offline: gone.flatMap((row) => {
        const job = byId.get(row.id);
        return job && row.since
          ? [{ jobId: job.id, company: job.company, title: job.title, days: daysBetween(berlinDate(row.since), today) }]
          : [];
      }),
      tasks: staleTasks(
        new Map(overview.jobs.map((job) => [job.id, { ...job, withdrawn: withdrawn.get(job.id) ?? false }])),
        cardTasks,
      ),
      suggestions: newSuggestions(
        {
          skills: profile?.skills ?? [],
          wantedJobTypes: profile?.wantedJobTypes ?? [],
          wantedFields: profile?.wantedFields ?? [],
          excludedKeywords: profile?.excludedKeywords ?? [],
        },
        profile?.waiting ?? 0,
        (profile?.newest ?? []).map((row) => ({ ...row, adText: row.ad_text })),
      ),
    },
  };
}

/** The user's suggestions from a search agent that are neither dismissed nor saved away. */
const waitingFor = (owner: number) =>
  sql`${suggestions.ownerId} = ${owner} and ${suggestions.dismissedAt} is null and ${suggestions.agentId} is not null`;

/** "Ziel ändern": applications per week, 1 to 20. */
export async function saveWeeklyGoal(ctx: Ctx, input: unknown): Promise<{ notice: string }> {
  const { goal } = parse(weeklyGoal, input);
  await ctx.db
    .insert(profiles)
    .values({ userId: ctx.user.id, weeklyGoal: goal })
    .onConflictDoUpdate({ target: profiles.userId, set: { weeklyGoal: goal } });
  return { notice: "Wochenziel gespeichert." };
}

/** The feed's "N abhaken" and its "Rückgängig": ticks the user's tasks off, or opens them again. */
export async function tickTasks(ctx: Ctx, input: unknown): Promise<{ count: number }> {
  const { ids, done } = parse(idsDone, input);
  const changed = await ctx.db
    .update(jobActions)
    .set({ completed: done })
    .where(and(eq(jobActions.ownerId, ctx.user.id), inArray(jobActions.id, ids)))
    .returning({ id: jobActions.id });
  if (!changed.length) throw ValidationError.of("ids", NO_TASK_SELECTED);
  return { count: changed.length };
}

/** The user's jobs among `ids`, locked; none is refused. */
async function lockJobs(tx: Tx, ctx: Ctx, ids: number[]) {
  const rows = await tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.ownerId, ctx.user.id), inArray(jobs.id, ids)))
    .orderBy(jobs.id)
    .for("update");
  if (!rows.length) throw ValidationError.of("ids", NO_JOB_SELECTED);
  return rows.map((row) => row.id);
}

/**
 * "als nachgefasst markieren" and its "Rückgängig": the job's "Nachfragen" step ticked off (or opened again), so the
 * feed drops the job. A job without the step gets one, due today.
 */
export async function markFollowedUp(ctx: Ctx, input: unknown, { now = new Date() } = {}): Promise<{ count: number }> {
  const { ids, done } = parse(idsDone, input);
  const today = berlinDate(now);
  return ctx.db.transaction(async (tx) => {
    const owned = await lockJobs(tx, ctx, ids);
    await tx
      .insert(jobActions)
      .values(
        owned.map((jobId) => ({
          ownerId: ctx.user.id,
          jobId,
          title: FOLLOW_UP_STEP.title,
          dueDate: today,
          category: FOLLOW_UP_STEP.category,
          suggestionKey: FOLLOW_UP_STEP.key,
          completed: done,
        })),
      )
      .onConflictDoUpdate({
        target: [jobActions.jobId, jobActions.suggestionKey],
        targetWhere: sql`${jobActions.suggestionKey} <> ''`,
        set: { completed: done },
      });
    return { count: owned.length };
  });
}

/**
 * The feed's "N archivieren" (offline ads). Archived jobs keep their date. The newly archived jobs' background work
 * stops at once, as with jobs/header.ts archiveJob.
 */
export async function archiveJobs(ctx: Ctx, input: unknown): Promise<{ count: number }> {
  const { ids } = parse(jobIds, input);
  const { count, archived } = await ctx.db.transaction(async (tx) => {
    const owned = await lockJobs(tx, ctx, ids);
    const rows = await tx
      .update(jobs)
      .set({ archivedAt: new Date() })
      .where(and(inArray(jobs.id, owned), isNull(jobs.archivedAt)))
      .returning({ id: jobs.id });
    const archived = rows.map((row) => row.id);
    await endRequests(tx, archived);
    return { count: owned.length, archived };
  });
  await cancelJobTasks(archived);
  return { count };
}

/** "Rückgängig" after archiving. */
export async function restoreJobs(ctx: Ctx, input: unknown): Promise<{ count: number }> {
  const { ids } = parse(jobIds, input);
  return ctx.db.transaction(async (tx) => {
    const owned = await lockJobs(tx, ctx, ids);
    await tx
      .update(jobs)
      .set({ archivedAt: null })
      .where(and(inArray(jobs.id, owned), isNotNull(jobs.archivedAt)));
    return { count: owned.length };
  });
}
