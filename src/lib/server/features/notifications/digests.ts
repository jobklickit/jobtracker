// Wochenrückblick and Tägliche Zusammenfassung by mail,
// switched on under Einstellungen → Erinnerungen (both off by
// default). No AI here.
// - Weekly review: Sundays from 18:00 Berlin time, once per ISO week (`profiles.weekly_email_week`): applications this
//   week against the weekly goal, jobs saved this week, up to five jobs worth following up.
// - Daily digest: from 8:00, once a day (`profiles.daily_email_day`), only when a task is due today or a follow-up is
//   due; a day with nothing due counts as handled too.
// Each mail goes out once: the profile row stays locked while the mail is sent and is marked in the same
// transaction, so a concurrent run skips it and a later run finds it marked; a failed send marks nothing and is
// retried on the next run. The schedules are in tasks.ts.
import { and, asc, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { jobActions, jobs, profiles, users } from "../../db/schema/index.ts";
import { env } from "../../env.ts";
import { daysBetween, followUpDue } from "../jobs/overview.ts";
import { berlinDate, berlinToday } from "../jobs/rules.ts";
import { taskPath } from "../planner/calendar.ts";
import { SIGNATURE, button, esc, layout, sendMail, type Mail } from "./mail.ts";
import { unsubscribeUrl } from "./unsubscribe.ts";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** The weekly review goes out on Sundays from 18:00, the daily digest every day from 8:00 (Berlin time). */
export const WEEKLY_HOUR = 18;
export const DAILY_HOUR = 8;
/** At most this many jobs to follow up in a mail. */
export const MAX_FOLLOW_UPS = 5;

export interface FollowUp {
  id: number;
  /** "Firma unbekannt" when the job has none. */
  company: string;
  title: string;
  /** Days since the application. */
  days: number;
}

export interface WeeklyReview {
  name: string;
  /** Applications (by application date) this ISO week. */
  applied: number;
  goal: number;
  /** "noch 2 diese Woche" or "Wochenziel erreicht". */
  summary: string;
  /** Jobs saved this week. */
  saved: number;
  followUps: FollowUp[];
  unsubscribeUrl: string;
}

export interface DailyDigest {
  name: string;
  /** Today's open tasks; `url` relative to the app. */
  tasks: { title: string; company: string; url: string }[];
  followUps: FollowUp[];
  unsubscribeUrl: string;
}

/** Berlin's weekday (0 = Sunday) and hour. */
function berlinClock(now: Date): { weekday: number; hour: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    hour: "numeric",
    hourCycle: "h23",
    timeZone: "Europe/Berlin",
  }).formatToParts(now);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return { weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(part("weekday")), hour: +part("hour") };
}

export function weeklyDue(now: Date): boolean {
  const { weekday, hour } = berlinClock(now);
  return weekday === 0 && hour >= WEEKLY_HOUR;
}

export function dailyDue(now: Date): boolean {
  return berlinClock(now).hour >= DAILY_HOUR;
}

function utcDay(day: string): Date {
  return new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)));
}

/** The Monday of `day`'s week ("YYYY-MM-DD"). */
export function weekStart(day: string): string {
  const date = utcDay(day);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

/** The ISO week as the old `iso_week` wrote it: "2026-W49". */
export function isoWeek(day: string): string {
  const thursday = utcDay(weekStart(day));
  thursday.setUTCDate(thursday.getUTCDate() + 3);
  const year = thursday.getUTCFullYear();
  const week = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / (7 * 86_400_000)) + 1;
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/** "Wochenziel erreicht" or "noch N diese Woche". */
export function weeklySummary(applied: number, goal: number): string {
  const left = goal - applied;
  return left <= 0 ? "Wochenziel erreicht" : `noch ${left} diese Woche`;
}

// ----------------------------------------------------------------------------------------------------------------
// Rendering: text and HTML exactly as the old templates (tests/fixtures/mails.json).

function followUpsText(followUps: FollowUp[]): string {
  if (!followUps.length) return "";
  const app = env.appSiteUrl;
  return (
    "\nNachfassen lohnt sich bei:\n" +
    followUps
      .map(
        (job) =>
          `- ${job.company}${job.title ? `, ${job.title}` : ""} (seit ${job.days} Tagen keine Antwort): ` +
          `${app}/jobs/${job.id}\n`,
      )
      .join("")
  );
}

function followUpsHtml(followUps: FollowUp[]): string {
  if (!followUps.length) return "";
  const app = esc(env.appSiteUrl);
  const items = followUps
    .map(
      (job) =>
        `<li><a href="${app}/jobs/${job.id}">${esc(job.company)}${job.title ? `, ${esc(job.title)}` : ""}</a>: ` +
        `seit ${job.days} Tagen keine Antwort</li>`,
    )
    .join("");
  return `
    <h2 style="font-size:16px;">Nachfassen lohnt sich bei</h2>
    <ul style="padding-left:20px;">
      ${items}
    </ul>
  `;
}

/** The end of both mails: Start, the unsubscribe link, the signature. */
function closingText(unsubscribe: string, what: string): string {
  return (
    `\nZu Start: ${env.appSiteUrl}/\n\n` +
    `${what} abbestellen (ein Klick, ohne Anmeldung): ${unsubscribe}\n\n${SIGNATURE}\n\n`
  );
}

function closingHtml(unsubscribe: string, what: string): string {
  return `  ${button(`${env.appSiteUrl}/`, "Zu Start")}
  <p style="font-size:13px;"><a href="${esc(unsubscribe)}">${what} abbestellen</a> (ein Klick, ohne Anmeldung).</p>
`;
}

export function weeklyReviewMail(to: string, review: WeeklyReview): Mail {
  const { name, applied, goal, summary, saved, followUps } = review;
  const plural = saved === 1 ? "" : "n";
  const text =
    `Hallo${name ? ` ${name}` : ""},\n\ndeine Woche bei jobklick.it:\n\n` +
    `- ${applied} von ${goal} Bewerbungen abgeschickt (${summary})\n` +
    `- ${saved} neue Stelle${plural} gespeichert\n` +
    followUpsText(followUps) +
    closingText(review.unsubscribeUrl, "Wochenrückblick");
  const html = layout(
    "Deine Woche bei jobklick.it",
    `
  <h1 style="font-size:22px;">Deine Woche${name ? `, ${esc(name)}` : ""}</h1>
  <p><strong>${applied} von ${goal}</strong> Bewerbungen abgeschickt, ${esc(summary)}<br>
     <strong>${saved}</strong> neue Stelle${plural} gespeichert</p>
  ${followUpsHtml(followUps)}
${closingHtml(review.unsubscribeUrl, "Wochenrückblick")}`,
  );
  return { to, subject: "Deine Woche bei jobklick.it", text, html };
}

export function dailyDigestMail(to: string, digest: DailyDigest): Mail {
  const { name, tasks, followUps } = digest;
  const app = env.appSiteUrl;
  const tasksText = tasks.length
    ? "\nHeute fällig:\n" +
      tasks.map((task) => `- ${task.title}${task.company ? ` (${task.company})` : ""}: ${app}${task.url}\n`).join("")
    : "";
  const text =
    `Hallo${name ? ` ${name}` : ""},\n\nheute bei jobklick.it:\n` +
    tasksText +
    followUpsText(followUps) +
    closingText(digest.unsubscribeUrl, "Tägliche Zusammenfassung");
  const tasksHtml = tasks.length
    ? `
    <h2 style="font-size:16px;">Heute fällig</h2>
    <ul style="padding-left:20px;">
      ${tasks
        .map(
          (task) =>
            `<li><a href="${esc(app)}${esc(task.url)}">${esc(task.title)}</a>` +
            `${task.company ? `, ${esc(task.company)}` : ""}</li>`,
        )
        .join("")}
    </ul>
  `
    : "";
  const html = layout(
    "Heute bei jobklick.it",
    `
  <h1 style="font-size:22px;">Heute${name ? `, ${esc(name)}` : ""}</h1>
  ${tasksHtml}
  ${followUpsHtml(followUps)}
${closingHtml(digest.unsubscribeUrl, "Tägliche Zusammenfassung")}`,
  );
  return { to, subject: "Heute bei jobklick.it", text, html };
}

// ----------------------------------------------------------------------------------------------------------------
// Data: the same numbers Start shows.

interface JobRow {
  id: number;
  company: string;
  title: string;
  status: (typeof jobs.$inferSelect)["status"];
  archivedAt: Date | null;
  applicationDate: string | null;
  createdAt: Date;
}

/** Every job of the user, newest first (the old list order). */
function userJobs(tx: Tx, userId: number): Promise<JobRow[]> {
  return tx
    .select({
      id: jobs.id,
      company: jobs.company,
      title: jobs.title,
      status: jobs.status,
      archivedAt: jobs.archivedAt,
      applicationDate: jobs.applicationDate,
      createdAt: jobs.createdAt,
    })
    .from(jobs)
    .where(eq(jobs.ownerId, userId))
    .orderBy(desc(jobs.createdAt), desc(jobs.id));
}

/** The jobs worth following up (Start's rule), longest waiting first, at most MAX_FOLLOW_UPS. */
async function followUpsOf(tx: Tx, userId: number, rows: JobRow[], after: number, today: string) {
  const followed = await tx
    .selectDistinct({ jobId: jobActions.jobId })
    .from(jobActions)
    .where(
      and(eq(jobActions.ownerId, userId), eq(jobActions.suggestionKey, "followup"), eq(jobActions.completed, true)),
    );
  const done = new Set(followed.map((row) => row.jobId));
  return rows
    .filter((row) =>
      followUpDue(
        {
          status: row.status,
          archived: row.archivedAt !== null,
          applicationDate: row.applicationDate,
        },
        today,
        after,
        done.has(row.id),
      ),
    )
    .sort((a, b) => (a.applicationDate! < b.applicationDate! ? -1 : a.applicationDate! > b.applicationDate! ? 1 : 0))
    .slice(0, MAX_FOLLOW_UPS)
    .map((row): FollowUp => ({
      id: row.id,
      company: row.company || "Firma unbekannt",
      title: row.title,
      days: daysBetween(row.applicationDate!, today),
    }));
}

/** A recipient row, locked for this transaction; null when another run holds it or it no longer qualifies. */
async function lockRecipient(tx: Tx, profileId: number, wants: ReturnType<typeof and>) {
  const [row] = await tx
    .select({
      profileId: profiles.id,
      userId: users.id,
      email: users.email,
      firstName: users.firstName,
      followUpDays: profiles.followUpDays,
      weeklyGoal: profiles.weeklyGoal,
    })
    .from(profiles)
    .innerJoin(users, eq(users.id, profiles.userId))
    .where(and(eq(profiles.id, profileId), wants))
    .for("update", { of: profiles, skipLocked: true });
  return row ?? null;
}

const reachable = and(eq(users.isActive, true), ne(users.email, ""));

function wantsWeekly(week: string) {
  return and(eq(profiles.weeklyEmail, true), reachable, ne(profiles.weeklyEmailWeek, week));
}

function wantsDaily(today: string) {
  return and(
    eq(profiles.dailyEmail, true),
    reachable,
    or(isNull(profiles.dailyEmailDay), ne(profiles.dailyEmailDay, today)),
  );
}

/** One user's weekly review, sent and marked once. Returns whether it went out. */
async function sendWeeklyReview(db: Db, profileId: number, today: string, now: Date): Promise<boolean> {
  const week = isoWeek(today);
  return db.transaction(async (tx) => {
    const recipient = await lockRecipient(tx, profileId, wantsWeekly(week));
    if (!recipient) return false;
    const rows = await userJobs(tx, recipient.userId);
    const monday = weekStart(today);
    const nextMonday = utcDay(monday);
    nextMonday.setUTCDate(nextMonday.getUTCDate() + 7);
    const end = nextMonday.toISOString().slice(0, 10);
    const applied = rows.filter(
      (row) => row.applicationDate && row.applicationDate >= monday && row.applicationDate < end,
    ).length;
    const review: WeeklyReview = {
      name: recipient.firstName,
      applied,
      goal: recipient.weeklyGoal,
      summary: weeklySummary(applied, recipient.weeklyGoal),
      saved: rows.filter((row) => berlinDate(row.createdAt) >= monday).length,
      followUps: await followUpsOf(tx, recipient.userId, rows, recipient.followUpDays, today),
      unsubscribeUrl: unsubscribeUrl(profileId, "weekly", now),
    };
    if (!(await sendMail(weeklyReviewMail(recipient.email, review)))) return false;
    await tx.update(profiles).set({ weeklyEmailWeek: week }).where(eq(profiles.id, profileId));
    return true;
  });
}

/** One user's daily digest: sent when something is due, and the day marked as handled either way. */
async function sendDailyDigest(db: Db, profileId: number, today: string, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const recipient = await lockRecipient(tx, profileId, wantsDaily(today));
    if (!recipient) return false;
    const tasks = await tx
      .select({
        id: jobActions.id,
        title: jobActions.title,
        jobId: jobActions.jobId,
        company: jobs.company,
        jobTitle: jobs.title,
      })
      .from(jobActions)
      .leftJoin(jobs, eq(jobs.id, jobActions.jobId))
      .where(
        and(
          eq(jobActions.ownerId, recipient.userId),
          eq(jobActions.completed, false),
          eq(jobActions.dismissed, false),
          eq(jobActions.dueDate, today),
        ),
      )
      .orderBy(sql`${jobActions.dueTime} asc nulls last`, asc(jobActions.id));
    const rows = await userJobs(tx, recipient.userId);
    const digest: DailyDigest = {
      name: recipient.firstName,
      tasks: tasks.map((task) => ({
        title: task.title.split(/\s+/).filter(Boolean).join(" "),
        company: task.jobId === null ? "" : task.company || task.jobTitle || "",
        url: taskPath(task.id, task.jobId),
      })),
      followUps: await followUpsOf(tx, recipient.userId, rows, recipient.followUpDays, today),
      unsubscribeUrl: unsubscribeUrl(profileId, "daily", now),
    };
    let sent = false;
    if (digest.tasks.length || digest.followUps.length) {
      if (!(await sendMail(dailyDigestMail(recipient.email, digest)))) return false;
      sent = true;
    }
    await tx.update(profiles).set({ dailyEmailDay: today }).where(eq(profiles.id, profileId));
    return sent;
  });
}

/** Runs `send` for every waiting profile; a failure for one is logged without address or SMTP details and retried on
 *  the next run, never stops the others. Returns how many mails went out. */
async function each(
  waiting: { profileId: number; userId: number }[],
  label: string,
  send: (profileId: number) => Promise<boolean>,
): Promise<number> {
  let count = 0;
  for (const { profileId, userId } of waiting) {
    try {
      if (await send(profileId)) count += 1;
    } catch (error) {
      console.warn(`${label} failed for account ${userId} (${(error as Error)?.name ?? "Error"})`);
    }
  }
  return count;
}

function waitingFor(db: Db, wants: ReturnType<typeof and>) {
  return db
    .select({ profileId: profiles.id, userId: profiles.userId })
    .from(profiles)
    .innerJoin(users, eq(users.id, profiles.userId))
    .where(wants)
    .orderBy(asc(profiles.id));
}

/** This week's review to everyone who wants one and hasn't got it yet, on Sundays from 18:00 and only where mail goes
 *  out. Returns how many mails went out. */
export async function sendWeeklyReviews(db: Db, now = new Date()): Promise<number> {
  if (!env.mailReady || !weeklyDue(now)) return 0;
  const today = berlinToday(now);
  const waiting = await waitingFor(db, wantsWeekly(isoWeek(today)));
  return each(waiting, "Weekly review", (profileId) => sendWeeklyReview(db, profileId, today, now));
}

/** Today's digest, from 8:00, once a day, only to those with something due. Returns how many mails went out. */
export async function sendDailyDigests(db: Db, now = new Date()): Promise<number> {
  if (!env.mailReady || !dailyDue(now)) return 0;
  const today = berlinToday(now);
  const waiting = await waitingFor(db, wantsDaily(today));
  return each(waiting, "Daily digest", (profileId) => sendDailyDigest(db, profileId, today, now));
}
