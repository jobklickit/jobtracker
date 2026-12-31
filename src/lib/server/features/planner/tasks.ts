// A job's tasks: create,
// edit, tick and untick, delete, and move to another day ("Auf morgen"). Each command takes the job from the page
// it is on and the task from the input; a task of another job or user is a NotFoundError. Every write keeps the
// model's rules: without a date no time and no reminder, and a moved date, time or reminder reminds again.
import { and, eq, sql } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { jobActions, jobs } from "../../db/schema/index.ts";
import { NotFoundError, parse } from "../../errors.ts";
import { idempotent, type Tx } from "../../idempotency.ts";
import { berlinToday, statusChange } from "../jobs/rules.ts";
import { taskCreate, taskDone, taskEdit, taskRef, taskReschedule, taskId } from "../../../schemas/planner.ts";
import { reminderMoved, undated } from "./rules.ts";
import { syncSuggestions } from "./suggestions.ts";

export const TASK_SAVED = "Gespeichert";

type Job = typeof jobs.$inferSelect;
type Action = typeof jobActions.$inferSelect;

/** The owner's job, locked for the write. */
async function lockJob(tx: Tx, ctx: Ctx, jobId: number): Promise<Job> {
  const [job] = await tx
    .select()
    .from(jobs)
    .where(and(eq(jobs.id, jobId), eq(jobs.ownerId, ctx.user.id)))
    .for("update");
  if (!job) throw new NotFoundError();
  return job;
}

/** The id of the task the input names; a malformed one is as missing as a foreign one. */
function idOf(input: unknown): number {
  const raw = input && typeof input === "object" ? (input as Record<string, unknown>).id : undefined;
  const result = taskId.safeParse(raw);
  if (!result.success) throw new NotFoundError();
  return result.data;
}

/** The user's task on this job, locked; the job is locked first (the order every planner write takes). */
async function lockTask(tx: Tx, ctx: Ctx, jobId: number, id: number): Promise<{ job: Job; task: Action }> {
  const job = await lockJob(tx, ctx, jobId);
  const [task] = await tx
    .select()
    .from(jobActions)
    .where(and(eq(jobActions.id, id), eq(jobActions.jobId, jobId), eq(jobActions.ownerId, ctx.user.id)))
    .for("update");
  if (!task) throw new NotFoundError();
  return { job, task };
}

/** Writes `change` to the task with the model's rules applied. */
async function saveTask(tx: Tx, task: Action, change: Partial<Action>): Promise<void> {
  const next = undated({ ...task, ...change });
  const moved = reminderMoved(task, next) && task.remindedAt !== null;
  await tx
    .update(jobActions)
    .set({ ...change, dueTime: next.dueTime, remind: next.remind, ...(moved ? { remindedAt: null } : {}) })
    .where(eq(jobActions.id, task.id));
}

/**
 * The add row: a new task of the user on this job, always dated (see `taskCreate`). An interview entry moves a saved
 * or submitted job to "Gespräch" (never back). `key` makes a retry answer the task saved before.
 */
export async function createTask(
  ctx: Ctx,
  jobId: number,
  input: unknown,
  { now = new Date() } = {},
): Promise<{ id: number; replayed: boolean }> {
  const today = berlinToday(now);
  const fields = parse(taskCreate(today), input);
  const values = undated({
    title: fields.title,
    dueDate: fields.due_date,
    dueTime: fields.due_time,
    category: fields.category ?? (fields.is_interview ? "interview" : "general"),
    remind: fields.remind ?? "none",
  });
  const { result, replayed } = await idempotent<{ id: number }>(
    ctx,
    { key: fields.key, operation: "tasks.create", payload: { jobId, interview: fields.is_interview, ...values } },
    async (tx) => {
      const job = await lockJob(tx, ctx, jobId);
      const [row] = await tx
        .insert(jobActions)
        .values({ ownerId: ctx.user.id, jobId, isInterview: fields.is_interview, ...values })
        .returning({ id: jobActions.id });
      if (fields.is_interview && (job.status === "NEW" || job.status === "APPLIED")) {
        // Only the status and its dates change; the job's "last changed" stays (old save(update_fields=["status"])).
        await tx
          .update(jobs)
          .set({ ...statusChange(job, "INTERVIEW", today), updatedAt: sql`${jobs.updatedAt}` })
          .where(eq(jobs.id, jobId));
        await syncSuggestions(tx, jobId);
      }
      return { id: row!.id };
    },
  );
  return { id: result.id, replayed };
}

/** The edit sheet: title, date, time and (when given) "Gehört zu" and "Erinnerung". A suggested step is then the
 *  user's: its date no longer follows the application date, and it stays visible. */
export async function editTask(ctx: Ctx, jobId: number, input: unknown): Promise<void> {
  const id = idOf(input);
  const fields = parse(taskEdit, input);
  await ctx.db.transaction(async (tx) => {
    const { task } = await lockTask(tx, ctx, jobId, id);
    await saveTask(tx, task, {
      title: fields.title,
      dueDate: fields.due_date,
      dueTime: fields.due_time,
      category: fields.category ?? task.category,
      remind: fields.remind ?? task.remind,
      modified: true,
    });
  });
}

/** The check button and "Erledigt": ticks a task off or opens it again. Repeating it changes nothing. */
export async function setTaskDone(ctx: Ctx, jobId: number, input: unknown): Promise<{ completed: boolean }> {
  const id = idOf(input);
  const { completed } = parse(taskDone, input);
  await ctx.db.transaction(async (tx) => {
    await lockTask(tx, ctx, jobId, id);
    await tx.update(jobActions).set({ completed }).where(eq(jobActions.id, id));
  });
  return { completed };
}

/** "Löschen": the user's own task is deleted; a suggested step is dismissed, so it is not suggested again. */
export async function deleteTask(ctx: Ctx, jobId: number, input: unknown): Promise<void> {
  const id = idOf(input);
  parse(taskRef, input);
  await ctx.db.transaction(async (tx) => {
    const { task } = await lockTask(tx, ctx, jobId, id);
    if (task.suggestionKey) await tx.update(jobActions).set({ dismissed: true }).where(eq(jobActions.id, id));
    else await tx.delete(jobActions).where(eq(jobActions.id, id));
  });
}

/** "Auf morgen" (Start) and the next-actions reschedule: a new day; title and time stay, the step is the user's. */
export async function rescheduleTask(ctx: Ctx, jobId: number, input: unknown): Promise<void> {
  const id = idOf(input);
  const { due_date } = parse(taskReschedule, input);
  await ctx.db.transaction(async (tx) => {
    const { task } = await lockTask(tx, ctx, jobId, id);
    await saveTask(tx, task, { dueDate: due_date, modified: true });
  });
}
