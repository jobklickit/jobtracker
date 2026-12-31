// Start's list: every job of the user, rated once (group, the most
// pressing fact for the progress line) and in the "Nächster Schritt" order. The browser groups, re-sorts and
// searches. The rules are pure functions below the query; labels and tones belong to the components.
import { and, desc, eq, isNull, lt, sql } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { coverLetters, jobActions, jobAnalysis, jobs, profiles, type JobStatus } from "../../db/schema/index.ts";
import { visible } from "../planner/visible.ts";
import { isProcessing } from "./processing.ts";
import { berlinDate, berlinToday } from "./rules.ts";
import { hostOf } from "./urls.ts";

/** Days before an ad's application deadline that put a saved job under "now". */
export const DEADLINE_SOON = 14;
/** `profiles.follow_up_days` for a user without a profile row (the column default). */
const FOLLOW_UP_DAYS = 14;

/** The server's grouping; the list folds `done` and `offline` into its Archiv together with archived jobs. */
export type OverviewGroup = "now" | "wait" | "saved" | "done" | "offline";

/** The most pressing fact about a job, first match wins; the list's status line names it. */
export type Progress =
  | { kind: "archived" }
  | { kind: "rejected"; withdrawn: boolean }
  | { kind: "offline" }
  | { kind: "followUp"; days: number }
  | { kind: "deadline"; days: number }
  | { kind: "overdue"; count: number }
  | { kind: "offer" }
  | { kind: "interview" }
  | { kind: "applied"; days: number }
  | { kind: "draft" }
  | { kind: "saved"; days: number };

export interface OverviewJob {
  id: number;
  title: string;
  company: string;
  location: string;
  /** The listing's host without "www.": the title's fallback. */
  host: string;
  status: JobStatus;
  tags: string[];
  archived: boolean;
  /** The ad is no longer online. */
  offline: boolean;
  /** The listing is still being fetched or parsed. */
  processing: boolean;
  createdAt: Date;
  updatedAt: Date;
  applicationDate: string | null;
  /** The star rating 1–3, or null. */
  interest: number | null;
  /** have / total over the required requirements (`jobs.fit_score`), or null without a fit. */
  fit: number | null;
  group: OverviewGroup;
  progress: Progress;
}

export interface Overview {
  /** Berlin's date, "YYYY-MM-DD". */
  today: string;
  /** Berlin's hour, 0–23: the greeting, the same on the server render and in the browser. */
  hour: number;
  /** Not archived, then archived; each in the "Nächster Schritt" order. */
  jobs: OverviewJob[];
}

/** Whole days from `from` to `to`, both "YYYY-MM-DD". */
export function daysBetween(from: string, to: string): number {
  const day = (value: string) => Date.UTC(+value.slice(0, 4), +value.slice(5, 7) - 1, +value.slice(8, 10));
  return Math.round((day(to) - day(from)) / 86_400_000);
}

/** The ad's JSON-LD validThrough as "YYYY-MM-DD" when its first ten characters read as a date (Python's
 *  `date.fromisoformat(value[:10])`: "2026-12-24" or "20261224"); otherwise null. */
export function deadlineOf(validThrough: string | null): string | null {
  const head = (validThrough ?? "").slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(head) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(head);
  if (!match) return null;
  const [, year, month, day] = match.map(Number) as [number, number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 1 || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

/** Follow-up due: applied at least `after` days ago (0 = never), still waiting, not
 *  archived, and the job's "followup" step not ticked off. An ad gone offline changes nothing: the answer is still due. */
export function followUpDue(
  job: { status: JobStatus; archived: boolean; applicationDate: string | null },
  today: string,
  after: number,
  followedUp: boolean,
): boolean {
  return (
    after > 0 &&
    !followedUp &&
    job.status === "APPLIED" &&
    !job.archived &&
    job.applicationDate !== null &&
    daysBetween(job.applicationDate, today) >= after
  );
}

/** An overdue task that makes a job "now": the user's own, or a suggested step they edited. Untouched suggestions
 *  go overdue on every application within days. */
export function ownTask(task: { suggestionKey: string; modified: boolean }): boolean {
  return !task.suggestionKey || task.modified;
}

/** A saved job whose ad went offline: too late to apply. Once an application is out, ads go offline as a matter of
 *  course, and the job stays in play. */
export const missed = (job: { status: JobStatus; offline: boolean }): boolean => job.offline && job.status === "NEW";

/** What `rate` needs to know about a job. */
export interface JobFacts {
  status: JobStatus;
  archived: boolean;
  offline: boolean;
  withdrawn: boolean;
  applicationDate: string | null;
  createdAt: Date;
  /** A document with text. */
  hasDraft: boolean;
  /** The ad's deadline ("YYYY-MM-DD"), see `deadlineOf`. */
  deadline: string | null;
  /** Due dates of the overdue own tasks. */
  overdue: string[];
  followUp: boolean;
}

export interface Rating {
  group: OverviewGroup;
  progress: Progress;
  /** The "Nächster Schritt" key: the soonest of deadline, oldest overdue task and application date (while
   *  waiting); null sorts last. */
  next: string | null;
}

/** Group, progress line and order key of one job. */
export function rate(job: JobFacts, today: string): Rating {
  const deadlineIn = job.status === "NEW" && job.deadline ? daysBetween(today, job.deadline) : null;
  const deadlineDays = deadlineIn !== null && deadlineIn >= 0 && deadlineIn <= DEADLINE_SOON ? deadlineIn : null;
  const overdue = [...job.overdue].sort();

  let group: OverviewGroup;
  if (missed(job)) group = "offline";
  else if (job.status === "REJECTED") group = "done";
  else if (
    job.status === "INTERVIEW" ||
    job.status === "OFFER" ||
    (job.status === "NEW" && (job.hasDraft || deadlineDays !== null)) ||
    overdue.length
  )
    group = "now";
  else if (job.status === "APPLIED") group = "wait";
  else group = "saved";

  let progress: Progress;
  if (job.archived) progress = { kind: "archived" };
  else if (job.status === "REJECTED") progress = { kind: "rejected", withdrawn: job.withdrawn };
  else if (missed(job)) progress = { kind: "offline" };
  else if (job.followUp) progress = { kind: "followUp", days: daysBetween(job.applicationDate!, today) };
  else if (deadlineDays !== null) progress = { kind: "deadline", days: deadlineDays };
  else if (overdue.length) progress = { kind: "overdue", count: overdue.length };
  else if (job.status === "OFFER") progress = { kind: "offer" };
  else if (job.status === "INTERVIEW") progress = { kind: "interview" };
  else if (job.status === "APPLIED" && job.applicationDate)
    progress = { kind: "applied", days: daysBetween(job.applicationDate, today) };
  else if (job.hasDraft) progress = { kind: "draft" };
  else progress = { kind: "saved", days: daysBetween(berlinDate(job.createdAt), today) };

  const urgent = [
    deadlineDays !== null ? job.deadline : null,
    overdue[0] ?? null,
    job.status === "APPLIED" ? job.applicationDate : null,
  ].filter((day): day is string => Boolean(day));
  return { group, progress, next: urgent.length ? urgent.sort()[0]! : null };
}

/** The "Nächster Schritt" order: soonest key first, jobs without one last; ties by the most recent change. Stable. */
export function byNextStep(a: { next: string | null; updatedAt: Date }, b: { next: string | null; updatedAt: Date }) {
  if (a.next !== b.next) {
    if (a.next === null) return 1;
    if (b.next === null) return -1;
    return a.next < b.next ? -1 : 1;
  }
  return b.updatedAt.getTime() - a.updatedAt.getTime();
}

/** Berlin's hour, 0–23. */
export function berlinHour(now: Date): number {
  return Number(
    new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: "Europe/Berlin" }).format(now),
  );
}

/** Start's list: every job of the signed-in user, rated and ordered. `now` pins the clock (tests). */
export async function overview(ctx: Ctx, input: { now?: Date } = {}): Promise<Overview> {
  const now = input.now ?? new Date();
  const today = berlinToday(now);
  const owner = ctx.user.id;
  const [rows, tasks, followed, [profile]] = await Promise.all([
    ctx.db
      .select({
        id: jobs.id,
        title: jobs.title,
        company: jobs.company,
        location: jobs.location,
        url: jobs.url,
        status: jobs.status,
        tags: jobs.tags,
        archivedAt: jobs.archivedAt,
        listingUnavailableAt: jobs.listingUnavailableAt,
        withdrawn: jobs.withdrawn,
        applicationDate: jobs.applicationDate,
        interest: jobs.interest,
        fitScore: jobs.fitScore,
        createdAt: jobs.createdAt,
        updatedAt: jobs.updatedAt,
        validThrough: jobAnalysis.validThrough,
        hasDraft: sql<boolean>`exists (select 1 from ${coverLetters} where ${coverLetters.jobId} = ${jobs.id} and ${coverLetters.text} <> '')`,
        processing: isProcessing(),
      })
      .from(jobs)
      .leftJoin(jobAnalysis, eq(jobAnalysis.jobId, jobs.id))
      .where(eq(jobs.ownerId, owner))
      .orderBy(desc(jobs.createdAt), desc(jobs.id)),
    // Open tasks of active jobs whose day has passed; visibility needs the job's status.
    ctx.db
      .select({
        jobId: jobActions.jobId,
        dueDate: jobActions.dueDate,
        suggestionKey: jobActions.suggestionKey,
        modified: jobActions.modified,
        completed: jobActions.completed,
        dismissed: jobActions.dismissed,
        jobStatus: jobs.status,
      })
      .from(jobActions)
      .innerJoin(jobs, eq(jobs.id, jobActions.jobId))
      .where(
        and(
          eq(jobActions.ownerId, owner),
          eq(jobs.ownerId, owner),
          isNull(jobs.archivedAt),
          eq(jobActions.completed, false),
          eq(jobActions.dismissed, false),
          lt(jobActions.dueDate, today),
        ),
      ),
    ctx.db
      .selectDistinct({ jobId: jobActions.jobId })
      .from(jobActions)
      .where(
        and(eq(jobActions.ownerId, owner), eq(jobActions.suggestionKey, "followup"), eq(jobActions.completed, true)),
      ),
    ctx.db.select({ followUpDays: profiles.followUpDays }).from(profiles).where(eq(profiles.userId, owner)),
  ]);

  const overdue = new Map<number, string[]>();
  for (const task of tasks) {
    if (task.jobId === null || task.dueDate === null) continue;
    if (!visible(task, task.jobStatus) || !ownTask(task)) continue;
    overdue.set(task.jobId, [...(overdue.get(task.jobId) ?? []), task.dueDate]);
  }
  const followedUp = new Set(followed.map((row) => row.jobId));
  const after = profile?.followUpDays ?? FOLLOW_UP_DAYS;

  const rated = rows.map((row) => {
    const facts = {
      status: row.status,
      archived: row.archivedAt !== null,
      offline: row.listingUnavailableAt !== null,
      applicationDate: row.applicationDate,
    };
    const rating = rate(
      {
        ...facts,
        withdrawn: row.withdrawn,
        createdAt: row.createdAt,
        hasDraft: row.hasDraft,
        deadline: deadlineOf(row.validThrough),
        overdue: overdue.get(row.id) ?? [],
        followUp: followUpDue(facts, today, after, followedUp.has(row.id)),
      },
      today,
    );
    const job: OverviewJob = {
      id: row.id,
      title: row.title,
      company: row.company,
      location: row.location,
      host: hostOf(row.url),
      status: row.status,
      tags: row.tags,
      archived: facts.archived,
      offline: facts.offline,
      processing: row.processing,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      applicationDate: row.applicationDate,
      interest: row.interest,
      fit: row.fitScore,
      group: rating.group,
      progress: rating.progress,
    };
    return { job, next: rating.next, updatedAt: row.updatedAt };
  });
  rated.sort((a, b) => Number(a.job.archived) - Number(b.job.archived) || byNextStep(a, b));
  return { today, hour: berlinHour(now), jobs: rated.map((entry) => entry.job) };
}
