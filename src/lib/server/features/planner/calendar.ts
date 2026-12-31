// The calendar subscription `/kalender/<token>.ics`: the user's visible, dated
// tasks as events, readable by calendar apps without a login. The output is byte-compatible with the old feed
// (tests/fixtures/calendar.json): the same UIDs `action-<id>@<host>`, so subscribed calendars update their events
// instead of duplicating them, the same escaping and the same 75-byte folding. Hand-written, no ICS library.
import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { jobActions, jobs, users, type JobStatus } from "../../db/schema/index.ts";
import { readFeedToken } from "./feed.ts";
import { visible } from "./visible.ts";

/** One task as the feed needs it. */
export interface FeedTask {
  id: number;
  title: string;
  /** "YYYY-MM-DD"; undated tasks are left out. */
  dueDate: string | null;
  /** "HH:MM:SS"; null for an all-day step. */
  dueTime: string | null;
  completed: boolean;
  /** Null for a general task. */
  job: { id: number; company: string; title: string } | null;
}

/** Where a task is shown: its job's page at the task, or Start for a general task. */
export function taskPath(id: number, jobId: number | null): string {
  return jobId === null ? "/" : `/jobs/${jobId}#action-${id}`;
}

/** RFC 5545 TEXT escaping as the old feed did it: carriage returns dropped; \ ; , and line breaks escaped. */
export function icsText(value: string): string {
  return value
    .replaceAll("\r", "")
    .replaceAll("\\", "\\\\")
    .replaceAll(";", "\\;")
    .replaceAll(",", "\\,")
    .replaceAll("\n", "\\n");
}

/** RFC 5545 folding: lines longer than 75 bytes continue on the next line after CRLF and a space, never inside a
 *  UTF-8 character. Continuation lines carry 74 bytes plus the space. */
export function fold(line: string): string {
  let data = Buffer.from(line, "utf8");
  const parts: string[] = [];
  while (data.length > 75) {
    let cut = parts.length ? 74 : 75;
    while (cut && (data[cut]! & 0xc0) === 0x80) cut -= 1;
    parts.push(data.subarray(0, cut).toString("utf8"));
    data = data.subarray(cut);
  }
  parts.push(data.toString("utf8"));
  return parts.join("\r\n ");
}

const compact = (day: string) => day.replaceAll("-", "");

/** "YYYYMMDD" of the day after `day` ("YYYY-MM-DD"). */
function nextDay(day: string): string {
  const next = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10) + 1));
  return next.toISOString().slice(0, 10).replaceAll("-", "");
}

/** Floating local "YYYYMMDDTHHMMSS" of `day` at `time`, plus `hours`. */
function localStamp(day: string, time: string, hours = 0): string {
  const [year, month, date] = [+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)];
  const at = new Date(Date.UTC(year, month, date, +time.slice(0, 2) + hours, +time.slice(3, 5), +time.slice(6, 8)));
  return at.toISOString().slice(0, 19).replace(/[-:]/g, "");
}

/**
 * The ICS document: one event per dated task, linking back to the task's page. Appointments get their time (floating
 * local time, an hour long); steps stay all-day. Completed tasks stay, marked "✓ ". `origin` and `host` are the
 * request's (the old `build_absolute_uri` and `get_host`); `now` is the DTSTAMP.
 */
export function calendar(tasks: FeedTask[], { origin, host, now }: { origin: string; host: string; now: Date }) {
  const stamp = `${now.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//jobklick.it//Kalender//DE",
    "CALSCALE:GREGORIAN",
    "X-WR-CALNAME:Bewerbungen",
    "REFRESH-INTERVAL;VALUE=DURATION:PT6H",
  ];
  for (const task of tasks) {
    if (!task.dueDate) continue; // "Kein Datum": nothing to put in a calendar
    const { job } = task;
    lines.push(
      "BEGIN:VEVENT",
      `UID:action-${task.id}@${host}`,
      `DTSTAMP:${stamp}`,
      ...(task.dueTime
        ? [`DTSTART:${localStamp(task.dueDate, task.dueTime)}`, `DTEND:${localStamp(task.dueDate, task.dueTime, 1)}`]
        : [`DTSTART;VALUE=DATE:${compact(task.dueDate)}`, `DTEND;VALUE=DATE:${nextDay(task.dueDate)}`]),
      "SUMMARY:" + icsText((task.completed ? "✓ " : "") + task.title + (job ? ` (${job.company || job.title})` : "")),
      "DESCRIPTION:" + icsText(job ? job.title : "Aufgabe"),
      "URL:" + origin + taskPath(task.id, job?.id ?? null),
      "TRANSP:TRANSPARENT",
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

/**
 * The feed of the token's user: null (a 404) unless the token is genuine, names an active user and their current
 * feed version (rotating the link or changing the password invalidates it). Tasks in the old order (date, time,
 * creation), only the visible ones.
 */
export async function calendarFeed(
  db: Db,
  token: string,
  request: { origin: string; host: string; now?: Date },
): Promise<string | null> {
  const signed = readFeedToken(token);
  if (!signed) return null;
  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.id, signed.userId),
        eq(users.isActive, true),
        sql`${users.calendarFeedVersion} = ${signed.version}::uuid`,
      ),
    );
  if (!user) return null;
  const rows = await db
    .select({
      id: jobActions.id,
      title: jobActions.title,
      dueDate: jobActions.dueDate,
      dueTime: jobActions.dueTime,
      completed: jobActions.completed,
      dismissed: jobActions.dismissed,
      suggestionKey: jobActions.suggestionKey,
      modified: jobActions.modified,
      jobId: jobs.id,
      company: jobs.company,
      jobTitle: jobs.title,
      jobStatus: jobs.status,
    })
    .from(jobActions)
    .leftJoin(jobs, eq(jobs.id, jobActions.jobId))
    .where(eq(jobActions.ownerId, user.id))
    .orderBy(sql`${jobActions.dueDate} asc nulls last`, sql`${jobActions.dueTime} asc nulls last`, asc(jobActions.id));
  const tasks = rows
    .filter((row) => visible(row, row.jobStatus as JobStatus | null))
    .map((row): FeedTask => ({
      id: row.id,
      title: row.title,
      dueDate: row.dueDate,
      dueTime: row.dueTime,
      completed: row.completed,
      job: row.jobId === null ? null : { id: row.jobId, company: row.company ?? "", title: row.jobTitle ?? "" },
    }));
  return calendar(tasks, { origin: request.origin, host: request.host, now: request.now ?? new Date() });
}
