// Task reminders by mail: the task's
// "Erinnerung" is "day" (9:00 Berlin time on the due date) or "before" (9:00 the day before). One mail per user lists
// all their tasks due for a reminder. A task is reminded once: `reminded_at` marks it, and the planner commands reset
// it whenever the date, time or reminder setting changes (planner/rules.ts `reminderMoved`). An overdue task isn't
// reminded of any more. The schedule (notifications/tasks.ts) runs `sendTaskReminders` every minute.
import { and, asc, eq, gte, inArray, isNull, ne, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { jobActions, jobs, users } from "../../db/schema/index.ts";
import { env } from "../../env.ts";
import { berlinToday } from "../jobs/rules.ts";
import { SIGNATURE, esc, layout, sendMail, type Mail } from "../notifications/mail.ts";
import { taskPath } from "./calendar.ts";

/** One line of the mail, ready to print. */
export interface ReminderLine {
  title: string;
  /** The job's company or title; "" for a general task. */
  company: string;
  /** "heute", "morgen" or "24.12.". */
  when: string;
  /** "14:30" or "". */
  time: string;
  /** Absolute link to the task. */
  url: string;
}

/** The old subject: the one task's title on one line, or the count. */
function subject(lines: ReminderLine[]): string {
  return lines.length === 1
    ? `Erinnerung: ${lines[0]!.title.split(/\s+/).filter(Boolean).join(" ")}`
    : `Erinnerung: ${lines.length} Aufgaben stehen an`;
}

const HINT = "Die Erinnerung stellst du in der Aufgabe unter „Erinnerung“ um oder ab.";

/** The reminder mail, text and HTML exactly as the old templates rendered them (tests/fixtures/mails.json). */
export function reminderMail(to: string, name: string, lines: ReminderLine[]): Mail {
  const count = lines.length;
  const text =
    `Hallo${name ? ` ${name}` : ""},\n\n` +
    `${count === 1 ? "diese Aufgabe steht an:" : `diese ${count} Aufgaben stehen an:`}\n` +
    lines
      .map(
        (line) =>
          `\n- ${line.title}${line.company ? ` (${line.company})` : ""}, fällig ${line.when}` +
          `${line.time ? ` um ${line.time}` : ""}\n  ${line.url}`,
      )
      .join("") +
    `\n\n${HINT}\n\n${SIGNATURE}\n\n`;
  const items = lines
    .map(
      (line) =>
        `<li><a href="${esc(line.url)}"><strong>${esc(line.title)}</strong></a>` +
        `${line.company ? `, ${esc(line.company)}` : ""}<br />fällig ${esc(line.when)}` +
        `${line.time ? ` um ${esc(line.time)}` : ""}</li>`,
    )
    .join("");
  const html = layout(
    "Erinnerung an deine Aufgaben",
    `
  <h1 style="font-size:22px;">${count === 1 ? "Diese Aufgabe steht an" : `${count} Aufgaben stehen an`}</h1>
  <ul style="padding-left:20px;">
    ${items}
  </ul>
  <p style="font-size:13px;">${HINT}</p>
`,
  );
  return { to, subject: subject(lines), text, html };
}

/** The day after `day` ("YYYY-MM-DD"). */
function tomorrow(day: string): string {
  const next = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10) + 1));
  return next.toISOString().slice(0, 10);
}

/** One task as a line of the mail. */
export function reminderLine(
  task: { id: number; title: string; dueDate: string; dueTime: string | null; jobId: number | null },
  job: { company: string; title: string } | null,
  today: string,
): ReminderLine {
  const when =
    task.dueDate === today
      ? "heute"
      : task.dueDate === tomorrow(today)
        ? "morgen"
        : `${task.dueDate.slice(8, 10)}.${task.dueDate.slice(5, 7)}.`;
  return {
    title: task.title,
    company: job ? job.company || job.title : "",
    when,
    time: task.dueTime ? task.dueTime.slice(0, 5) : "",
    url: env.appSiteUrl + taskPath(task.id, task.jobId),
  };
}

/** Open tasks whose reminder moment (9:00 Berlin on the day, or the day before) has come and that weren't reminded
 *  of yet, of active users with an address; overdue tasks no more. */
function due(now: Date) {
  return and(
    eq(jobActions.completed, false),
    eq(jobActions.dismissed, false),
    isNull(jobActions.remindedAt),
    gte(jobActions.dueDate, berlinToday(now)),
    inArray(jobActions.remind, ["day", "before"]),
    eq(users.isActive, true),
    ne(users.email, ""),
    sql`((${jobActions.dueDate} - case when ${jobActions.remind} = 'before' then 1 else 0 end) + time '09:00')
          at time zone 'Europe/Berlin' <= ${now.toISOString()}::timestamptz`,
  );
}

/** One user's reminder mail, sent once: the tasks stay locked until they are marked, so a second run at the same
 *  time skips them and a later one finds them marked. A failed send marks nothing (retried next run). */
async function remindOwner(db: Db, ownerId: number, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({
        id: jobActions.id,
        title: jobActions.title,
        dueDate: jobActions.dueDate,
        dueTime: jobActions.dueTime,
        jobId: jobActions.jobId,
        email: users.email,
        firstName: users.firstName,
        company: jobs.company,
        jobTitle: jobs.title,
      })
      .from(jobActions)
      .innerJoin(users, eq(users.id, jobActions.ownerId))
      .leftJoin(jobs, eq(jobs.id, jobActions.jobId))
      .where(and(eq(jobActions.ownerId, ownerId), due(now)))
      .orderBy(asc(jobActions.dueDate), sql`${jobActions.dueTime} asc nulls last`, asc(jobActions.id))
      .for("update", { of: jobActions, skipLocked: true });
    const [first] = rows;
    if (!first) return false;
    const today = berlinToday(now);
    const lines = rows.map((row) =>
      reminderLine(
        { ...row, dueDate: row.dueDate! },
        row.jobId === null ? null : { company: row.company ?? "", title: row.jobTitle ?? "" },
        today,
      ),
    );
    if (!(await sendMail(reminderMail(first.email, first.firstName, lines)))) return false;
    await tx
      .update(jobActions)
      .set({ remindedAt: now })
      .where(
        inArray(
          jobActions.id,
          rows.map((row) => row.id),
        ),
      );
    return true;
  });
}

/** The reminders due at `now`, one mail per user; returns how many mails went out. Nothing without mail. A failure
 *  for one user is logged (no address, no SMTP answer) and retried on the next run, never stops the others. */
export async function sendTaskReminders(db: Db, now = new Date()): Promise<number> {
  if (!env.mailReady) return 0;
  const owners = await db
    .selectDistinct({ ownerId: jobActions.ownerId })
    .from(jobActions)
    .innerJoin(users, eq(users.id, jobActions.ownerId))
    .where(due(now))
    .orderBy(asc(jobActions.ownerId));
  let count = 0;
  for (const { ownerId } of owners) {
    try {
      if (await remindOwner(db, ownerId, now)) count += 1;
    } catch (error) {
      console.warn(`Task reminder failed for user ${ownerId} (${(error as Error)?.name ?? "Error"})`);
    }
  }
  return count;
}
