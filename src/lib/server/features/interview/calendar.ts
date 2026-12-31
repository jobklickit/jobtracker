// "In Kalender übernehmen": a round's appointment as a one-event
// calendar file. Escaping and folding are the calendar feed's (planner/calendar.ts); the event's times are floating
// local times like the feed's, and its end is the round's (lib/features/interview/rounds.ts endMinutes).
import { and, eq } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { contacts, jobs } from "../../db/schema/index.ts";
import { NotFoundError } from "../../errors.ts";
import { endMinutes, whereLabel } from "../../../features/interview/rounds.ts";
import type { InterviewMode } from "../../../schemas/interview.ts";
import { fold, icsText } from "../planner/calendar.ts";
import { appointmentRows, roundRows } from "./queries.ts";
import { showRounds } from "./rules.ts";

const hhmm = (time: string | null) => (time ? time.slice(0, 5) : null);

/** Floating local "YYYYMMDDTHHMMSS" of `day` plus `minutes` (past midnight it is the next day). */
function stamp(day: string, minutes: number): string {
  const at = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10), 0, minutes));
  return at.toISOString().slice(0, 19).replace(/[-:]/g, "");
}

const compact = (day: string) => day.replaceAll("-", "");

/** "YYYYMMDD" of the day after `day`. */
function nextDay(day: string): string {
  return compact(
    new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10) + 1)).toISOString().slice(0, 10),
  );
}

export interface RoundCalendar {
  body: string;
  filename: string;
}

/**
 * The `.ics` of the user's round `roundId` on job `jobId`. NotFoundError unless the round is the job's and shows an
 * appointment with a date. `origin` and `host` are the request's; `now` is the DTSTAMP.
 */
export async function roundCalendar(
  ctx: Ctx,
  jobId: number,
  roundId: number,
  { origin, host, now = new Date() }: { origin: string; host: string; now?: Date },
): Promise<RoundCalendar> {
  const [job] = await ctx.db
    .select({ title: jobs.title, company: jobs.company })
    .from(jobs)
    .where(and(eq(jobs.id, jobId), eq(jobs.ownerId, ctx.user.id)));
  if (!job) throw new NotFoundError();
  const [rounds, tasks] = await Promise.all([roundRows(ctx.db, jobId), appointmentRows(ctx.db, jobId)]);
  const entry = showRounds(
    rounds,
    tasks.filter((task) => task.isInterview),
  ).find(({ round }) => round?.id === roundId);
  const round = entry?.round;
  const task = entry?.shown;
  if (!round || !task?.dueDate) throw new NotFoundError();
  const [contact] = round.contactId
    ? await ctx.db.select({ name: contacts.name }).from(contacts).where(eq(contacts.id, round.contactId))
    : [];

  const time = { date: task.dueDate, start: hhmm(task.dueTime), end: hhmm(round.endTime), completed: task.completed };
  const end = endMinutes(time);
  const start = time.start ? Number(time.start.slice(0, 2)) * 60 + Number(time.start.slice(3, 5)) : null;
  const when =
    start !== null && end !== null
      ? [`DTSTART:${stamp(task.dueDate, start)}`, `DTEND:${stamp(task.dueDate, end)}`]
      : [`DTSTART;VALUE=DATE:${compact(task.dueDate)}`, `DTEND;VALUE=DATE:${nextDay(task.dueDate)}`];
  const who = contact?.name ?? "";
  const where = whereLabel({ mode: round.mode as InterviewMode, location: round.location });
  const details = [job.title, who ? `Mit ${who}` : "", where].filter(Boolean).join("\n");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//jobklick.it//Gespräch//DE",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:interview-${round.id}-${task.id}@${host}`,
    `DTSTAMP:${now.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`,
    ...when,
    "SUMMARY:" + icsText(`${round.name} (${job.company || job.title})`),
    "DESCRIPTION:" + icsText(details),
    ...(round.location ? ["LOCATION:" + icsText(round.location)] : []),
    `URL:${origin}/jobs/${jobId}#gespraech`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return { body: lines.map(fold).join("\r\n") + "\r\n", filename: `gespraech-${jobId}-${round.id}.ics` };
}
