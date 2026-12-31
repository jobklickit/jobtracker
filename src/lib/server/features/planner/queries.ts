// The planner's reads: a job's
// visible tasks for its Aufgaben card and its "Als Nächstes", and every visible task of a user (the calendar feed,
// reminders and mails). Owner-scoped: a foreign job is a NotFoundError. Plain data only (brief rule 5); "Heute",
// the CTA links and the colours are the components'.
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import type { Db } from "../../db/client.ts";
import { jobActions, jobs, type JobStatus } from "../../db/schema/index.ts";
import { NotFoundError } from "../../errors.ts";
import { jobPageRows } from "../jobs/page-rows.ts";
import { berlinToday } from "../jobs/rules.ts";
import type { Reminder, TaskCategory } from "../../../schemas/planner.ts";
import { nextActions, pickLetter, type NextActions, type Task } from "./rules.ts";
import { visible } from "./visible.ts";

export type { NextActions, Task } from "./rules.ts";

/** The columns of a Task, for selects. */
export const taskColumns = {
  id: jobActions.id,
  title: jobActions.title,
  dueDate: jobActions.dueDate,
  dueTime: jobActions.dueTime,
  completed: jobActions.completed,
  isInterview: jobActions.isInterview,
  suggestionKey: jobActions.suggestionKey,
  modified: jobActions.modified,
  dismissed: jobActions.dismissed,
  category: jobActions.category,
  remind: jobActions.remind,
};

/** The planner's order: date (undated last), time (none last), then oldest first. */
export const taskOrder = [
  sql`${jobActions.dueDate} asc nulls last`,
  sql`${jobActions.dueTime} asc nulls last`,
  asc(jobActions.id),
];

/** A selected task row. */
interface TaskRow {
  id: number;
  title: string;
  dueDate: string | null;
  dueTime: string | null;
  completed: boolean;
  isInterview: boolean;
  suggestionKey: string;
  modified: boolean;
  category: string;
  remind: string;
}

/** A selected row as a Task: the time as "HH:MM". */
export function toTask(row: TaskRow): Task {
  return {
    id: row.id,
    title: row.title,
    dueDate: row.dueDate,
    dueTime: row.dueTime ? row.dueTime.slice(0, 5) : null,
    completed: row.completed,
    isInterview: row.isInterview,
    suggestionKey: row.suggestionKey,
    modified: row.modified,
    category: row.category as TaskCategory,
    remind: row.remind as Reminder,
  };
}

/** The job page's planner sections. */
export interface JobPlanner {
  /** Berlin's date: "Heute", "überfällig" and the quick picks count from it. */
  today: string;
  /** The visible tasks in the planner's order (Aufgaben). */
  tasks: Task[];
  /** "Als Nächstes". */
  next: NextActions;
}

/**
 * The job's Aufgaben and "Als Nächstes". `doc` is the page's `?doc=` value: on a saved job the card is about that
 * letter if it is one (the letter's text is never read, only whether it is blank).
 */
export async function jobPlanner(
  ctx: Ctx,
  jobId: number,
  input: { doc?: string | null; now?: Date } = {},
): Promise<JobPlanner> {
  // The job's rows as the page reads them (features/jobs/page-rows.ts): its tasks in the planner's order.
  const page = await jobPageRows(ctx, jobId);
  if (!page) throw new NotFoundError();
  const job = { status: page.job.status, applicationDate: page.job.applicationDate };
  const tasks = page.tasks.filter((row) => visible(row, job.status)).map(toTask);
  const letters =
    job.status === "NEW"
      ? page.letters
          .filter((letter) => letter.kind === "letter")
          .map((letter) => ({
            id: letter.id,
            title: letter.title,
            outline: letter.outline,
            started: !page.blankLetters.includes(letter.id),
          }))
      : [];
  return {
    today: berlinToday(input.now),
    tasks,
    next: nextActions(job, tasks, pickLetter(letters, input.doc ?? null)),
  };
}

/** A task with its job, for lists across jobs (calendar feed, reminders, mails). */
export interface PlannedTask extends Task {
  /** Null: a general task without a job. */
  jobId: number | null;
  jobTitle: string;
  jobCompany: string;
  jobStatus: JobStatus | null;
}

/**
 * Every visible task of the user (own tasks always; suggested steps as `visible` decides), in the planner's order,
 * general tasks included. `where` narrows further (e.g. open ones with a reminder). For the calendar feed, the
 * reminders and the mails; no page reads it.
 */
export async function visibleTasksOf(db: Db, userId: number, where?: SQL): Promise<PlannedTask[]> {
  const rows = await db
    .select({
      ...taskColumns,
      jobId: jobActions.jobId,
      jobTitle: jobs.title,
      jobCompany: jobs.company,
      jobStatus: jobs.status,
    })
    .from(jobActions)
    .leftJoin(jobs, eq(jobs.id, jobActions.jobId))
    .where(and(eq(jobActions.ownerId, userId), where))
    .orderBy(...taskOrder);
  return rows
    .filter((row) => visible(row, row.jobStatus))
    .map((row) => ({
      ...toTask(row),
      jobId: row.jobId,
      jobTitle: row.jobTitle ?? "",
      jobCompany: row.jobCompany ?? "",
      jobStatus: row.jobStatus,
    }));
}
