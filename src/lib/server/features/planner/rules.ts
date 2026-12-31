// The planner's rules as pure functions:
// the suggested steps after an application, what a changed task means for its reminder,
// the job page's "Als Nächstes" and Start's three cards. Plain data in, plain data out; labels belong to the
// components (brief rule 5). Dates are Berlin calendar days ("YYYY-MM-DD").
import type { JobStatus } from "../../db/schema/index.ts";
import { addDays } from "../../../schemas/planner.ts";
import type { Reminder, TaskCategory } from "../../../schemas/planner.ts";
import { outlineProgress } from "../documents/rules.ts";
import { missed } from "../jobs/overview.ts";
import { visible } from "./visible.ts";

export type SuggestionKey = "receipt" | "prepare" | "followup" | "review";

/** The suggested application steps, relative to the application date. Product defaults, not employer deadlines;
 *  the dates stay editable. `followup`'s offset is the profile's "Nachfassen ohne Antwort nach". */
export const STEPS: readonly { key: SuggestionKey; title: string; offset: number; category: TaskCategory }[] = [
  { key: "receipt", title: "Unterlagen und Versandbestätigung prüfen", offset: 1, category: "general" },
  { key: "prepare", title: "Auf mögliche Rückfragen vorbereiten", offset: 3, category: "general" },
  { key: "followup", title: "Bei ausbleibender Rückmeldung nachfragen", offset: 14, category: "followup" },
  { key: "review", title: "Bewerbungsstand und nächste Schritte prüfen", offset: 21, category: "general" },
];

/** The profile's choices for the steps; a user without a profile gets the defaults. */
export interface StepPreferences {
  /** Days without an answer before following up; 0 = never. */
  followUpDays: number;
  /** All steps, or only the follow-up. */
  detailedSteps: boolean;
}
export const DEFAULT_STEP_PREFERENCES: StepPreferences = { followUpDays: 14, detailedSteps: true };

/** A day on a weekend moves to the next Monday. */
export function workday(day: string): string {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return weekday === 6 ? addDays(day, 2) : weekday === 0 ? addDays(day, 1) : day;
}

/** The steps the owner wants for an application sent on `applicationDate`, with their due dates. */
export function suggestedSteps(applicationDate: string, preferences: StepPreferences) {
  return STEPS.flatMap((step) => {
    const offset = step.key === "followup" ? preferences.followUpDays : step.offset;
    if (step.key === "followup" ? !offset : !preferences.detailedSteps) return [];
    return [
      { key: step.key, title: step.title, category: step.category, dueDate: workday(addDays(applicationDate, offset)) },
    ];
  });
}

/** What decides when a task's reminder goes out. */
export interface ReminderMoment {
  dueDate: string | null;
  dueTime: string | null;
  remind: Reminder | string;
}

/** A moved date, time or reminder setting reminds again. */
export function reminderMoved(before: ReminderMoment, after: ReminderMoment): boolean {
  return before.dueDate !== after.dueDate || before.dueTime !== after.dueTime || before.remind !== after.remind;
}

/** Without a date a task has no time of day and nothing to remind of. */
export function undated<T extends ReminderMoment>(task: T): T {
  return task.dueDate ? task : { ...task, dueTime: null, remind: "none" };
}

/** A task as the job page, Start and the calendar see it. */
export interface Task {
  id: number;
  title: string;
  /** "YYYY-MM-DD", or null: "Kein Datum", listed last. */
  dueDate: string | null;
  /** "HH:MM", or null. */
  dueTime: string | null;
  completed: boolean;
  /** An interview appointment, listed under "Gespräch". */
  isInterview: boolean;
  /** "" for the user's own tasks; else the suggested step it is. */
  suggestionKey: string;
  /** The user changed the suggested step. */
  modified: boolean;
  category: TaskCategory;
  remind: Reminder;
}

/** An open, dated task before today. An undated task is never late. */
export const late = (task: Pick<Task, "dueDate" | "completed">, today: string): boolean =>
  !task.completed && task.dueDate !== null && task.dueDate < today;

// The Aufbau parts of a cover letter and "2 von 5 Abschnitten" belong to the editor (features/documents).
export { LETTER_PARTS, outlineProgress } from "../documents/rules.ts";

export type NextMode = "prepare" | "send" | "next" | "application_date" | "idle";

/** A letter of the job, as "Als Nächstes" picks one. */
export interface LetterChoice {
  id: number;
  title: string;
  outline: unknown;
  /** Text beyond whitespace. */
  started: boolean;
}

/** The job page's "Als Nächstes". */
export interface NextActions {
  mode: NextMode;
  /** The earliest open visible task. */
  next: Task | null;
  /** The two after it. */
  later: Task[];
  /** Visible tasks, open or done. */
  total: number;
  /** The letter the card links to (`?doc=<id>#kommunikation`), on a saved (NEW) job. */
  documentId: number | null;
  /** No open task but a started letter on a NEW job: finish it ("<title> fertigstellen"). */
  letter: { title: string; done: number; total: number } | null;
}

/** The letter the card is about: the one opened with `?doc=` if it is a letter, else the first started, else the
 *  first. `doc` is the raw query value; anything but a plain id is ignored. */
export function pickLetter(letters: readonly LetterChoice[], doc: string | null): LetterChoice | null {
  const wanted = doc && /^\d{1,18}$/.test(doc) ? Number(doc) : null;
  return (
    letters.find((letter) => letter.id === wanted) ??
    [...letters].sort((a, b) => Number(b.started) - Number(a.started) || a.id - b.id)[0] ??
    null
  );
}

/**
 * The card's state. `tasks` are the job's visible tasks in their order (date, time, id). Mode: a NEW job is `send`
 * with a started letter, else `prepare`; otherwise an open task makes it `next`; a submitted job without an
 * application date asks for one; else `idle`.
 */
export function nextActions(
  job: { status: JobStatus; applicationDate: string | null },
  tasks: readonly Task[],
  letter: LetterChoice | null,
): NextActions {
  const open = tasks.filter((task) => !task.completed);
  const next = open[0] ?? null;
  let mode: NextMode;
  if (job.status === "NEW") mode = letter?.started ? "send" : "prepare";
  else if (next) mode = "next";
  else if (!job.applicationDate && ["APPLIED", "INTERVIEW", "OFFER"].includes(job.status)) mode = "application_date";
  else mode = "idle";
  return {
    mode,
    next,
    later: open.slice(1, 3),
    total: tasks.length,
    documentId: job.status === "NEW" ? (letter?.id ?? null) : null,
    letter: mode === "send" && !next && letter ? { title: letter.title, ...outlineProgress(letter.outline) } : null,
  };
}

// Start's cards.

/** Als Nächstes candidates; the browser skips the ones put off until tomorrow. */
export const NEXT_MAX = 4;
/** Weeks in Diese Woche: this ISO week and the five before. */
export const WEEKS = 6;
/** Old tasks listed by name in the feed's sheet; the rest are counted. */
export const FEED_SHOWN = 5;

/** A job as the cards read it (Start's list row has all of it). */
export interface CardJob {
  id: number;
  title: string;
  company: string;
  status: JobStatus;
  archived: boolean;
  offline: boolean;
  applicationDate: string | null;
  /** have / total of the requirements, or null. */
  fit: number | null;
  createdAt: Date;
  updatedAt: Date;
  /** The ad's deadline in days, when it is within the "soon" window. */
  deadlineDays: number | null;
}

/** Still in play: not archived, not closed, and applied for or still online. */
export const active = (job: Pick<CardJob, "archived" | "offline" | "status">): boolean =>
  !job.archived && !missed(job) && job.status !== "REJECTED";

/** A document with text on a job. */
export interface Draft {
  id: number;
  jobId: number;
  kind: string;
  title: string;
  outline: unknown;
  updatedAt: Date;
}

/** An open task the cards consider, with its job's status. */
export interface CardTask {
  id: number;
  jobId: number;
  title: string;
  dueDate: string | null;
  suggestionKey: string;
  modified: boolean;
  completed: boolean;
  dismissed: boolean;
}

export type NextItem =
  | {
      kind: "task";
      key: string;
      jobId: number;
      taskId: number;
      title: string;
      company: string;
      jobTitle: string;
      due: string;
    }
  | {
      kind: "draft";
      key: string;
      jobId: number;
      documentId: number;
      /** The document's kind and title: "<title or kind label> für <Firma> fertigstellen". */
      documentKind: string;
      documentTitle: string;
      company: string;
      jobTitle: string;
      updatedAt: Date;
      /** A cover letter's ticked Aufbau parts. */
      progress: { done: number; total: number } | null;
    }
  | {
      kind: "start";
      key: string;
      jobId: number;
      company: string;
      jobTitle: string;
      deadlineDays: number | null;
      fit: number | null;
    };

const fitRatio = (job: Pick<CardJob, "fit">) => job.fit ?? -1;

/**
 * Als Nächstes: tasks due today or late (the user's own or edited ones), then the most recently edited draft of a
 * saved job, then the saved job to start with (deadline first, else best fit). At most NEXT_MAX.
 */
export function nextItems(
  jobs: readonly CardJob[],
  tasks: readonly CardTask[],
  drafts: readonly Draft[],
  today: string,
): NextItem[] {
  const byId = new Map(jobs.filter(active).map((job) => [job.id, job]));
  const items: NextItem[] = [];
  for (const task of tasks) {
    const job = byId.get(task.jobId);
    if (!job || task.completed || task.dismissed || task.dueDate === null || task.dueDate > today) continue;
    if ((task.suggestionKey && !task.modified) || !visible(task, job.status)) continue;
    items.push({
      kind: "task",
      key: `task-${task.id}`,
      jobId: job.id,
      taskId: task.id,
      title: task.title,
      company: job.company,
      jobTitle: job.title,
      due: task.dueDate,
    });
  }
  items.sort((a, b) => (a.kind === "task" && b.kind === "task" ? a.due.localeCompare(b.due) : 0));
  const saved = (job: CardJob) => job.status === "NEW";
  const written = drafts.filter((doc) => {
    const job = byId.get(doc.jobId);
    return job !== undefined && saved(job);
  });
  const latest = written.reduce<Draft | null>(
    (best, doc) => (!best || doc.updatedAt > best.updatedAt ? doc : best),
    null,
  );
  if (latest) {
    const job = byId.get(latest.jobId)!;
    items.push({
      kind: "draft",
      key: `doc-${latest.id}`,
      jobId: job.id,
      documentId: latest.id,
      documentKind: latest.kind,
      documentTitle: latest.title,
      company: job.company,
      jobTitle: job.title,
      updatedAt: latest.updatedAt,
      progress: latest.kind === "letter" ? outlineProgress(latest.outline) : null,
    });
  }
  const withDraft = new Set(drafts.map((doc) => doc.jobId));
  // Newest first, so ties go to the most recently saved job (the old list order).
  const fresh = [...byId.values()]
    .filter((job) => saved(job) && !withDraft.has(job.id))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id);
  const first = fresh.reduce<CardJob | null>((best, job) => {
    if (!best) return job;
    const key = (j: CardJob) => [j.deadlineDays ?? 99, -fitRatio(j)] as const;
    const [a, b] = [key(job), key(best)];
    return a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]) ? job : best;
  }, null);
  if (first)
    items.push({
      kind: "start",
      key: `job-${first.id}`,
      jobId: first.id,
      company: first.company,
      jobTitle: first.title,
      deadlineDays: first.deadlineDays,
      fit: first.fit,
    });
  return items.slice(0, NEXT_MAX);
}

/** The Monday of the ISO week of `day`. */
export function weekStart(day: string): string {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
  return addDays(day, 1 - weekday);
}

/** The ISO week number of `day`. */
export function isoWeek(day: string): number {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7));
  return Math.ceil(((date.getTime() - Date.UTC(date.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7);
}

export interface Weekly {
  goal: number;
  /** Applications this week. */
  count: number;
  /** Oldest first; the last is this week. */
  weeks: { week: number; count: number; current: boolean }[];
  /** The saved job that would fit next, while the goal is not reached. */
  pick: { jobId: number; company: string } | null;
}

/** Diese Woche: applications (by application date, archived and closed ones too) per ISO week against the goal. */
export function weekly(jobs: readonly CardJob[], goal: number, today: string): Weekly {
  const monday = weekStart(today);
  const weeks = [];
  for (let back = WEEKS - 1; back >= 0; back--) {
    const start = addDays(monday, -7 * back);
    const end = addDays(start, 7);
    const count = jobs.filter(
      (job) => job.applicationDate && job.applicationDate >= start && job.applicationDate < end,
    ).length;
    weeks.push({ week: isoWeek(start), count, current: back === 0 });
  }
  const count = weeks.at(-1)!.count;
  const saved = jobs.filter((job) => active(job) && job.status === "NEW" && job.company);
  const pick =
    goal - count > 0
      ? saved.reduce<CardJob | null>(
          (best, job) =>
            !best ||
            fitRatio(job) > fitRatio(best) ||
            (fitRatio(job) === fitRatio(best) && job.updatedAt > best.updatedAt)
              ? job
              : best,
          null,
        )
      : null;
  return { goal, count, weeks, pick: pick ? { jobId: pick.id, company: pick.company } : null };
}

/** The weekly e-mail's line: "Wochenziel erreicht" or "noch N diese Woche". */
export function weeklySummary({ goal, count }: Pick<Weekly, "goal" | "count">): string {
  return count >= goal ? "Wochenziel erreicht" : `noch ${goal - count} diese Woche`;
}

/** Why an old task is offered for ticking off. */
export type StaleReason = "withdrawn" | "rejected" | "archived";

/** Für dich erledigt's old tasks: open tasks of rejected or archived applications, as far as they show. */
export function staleTasks(
  jobs: ReadonlyMap<
    number,
    { status: JobStatus; archived: boolean; withdrawn: boolean; company: string; title: string }
  >,
  tasks: readonly CardTask[],
) {
  const found = tasks.filter((task) => {
    const job = jobs.get(task.jobId);
    return (
      job !== undefined &&
      (job.status === "REJECTED" || job.archived) &&
      !task.completed &&
      !task.dismissed &&
      visible(task, job.status)
    );
  });
  return {
    ids: found.map((task) => task.id),
    items: found.slice(0, FEED_SHOWN).map((task) => {
      const job = jobs.get(task.jobId)!;
      const reason: StaleReason = job.status === "REJECTED" ? (job.withdrawn ? "withdrawn" : "rejected") : "archived";
      return { id: task.id, title: task.title, company: job.company || job.title, reason };
    }),
  };
}
