// The Gespräch tab's data: the rounds with their appointments, the
// questions, whether AI can prepare, and whether a preparation is running. Reads only: never saves the implicit
// Erstgespräch, never asks the AI. Plain data; the labels, the phase and the Spickzettel are the browser's
// (lib/features/interview). The notes are the job page's (`jobNotes`); the Spickzettel reads its `passung`.
import { and, asc, eq, like, or, sql } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import type { Db } from "../../db/client.ts";
import { interviewRounds, jobActions, jobs } from "../../db/schema/index.ts";
import { NotFoundError } from "../../errors.ts";
import type { Tx } from "../../idempotency.ts";
import { aiStatus } from "../../ai/client.ts";
import type { InterviewItemKind, InterviewMode } from "../../../schemas/interview.ts";
import { jobPageRows } from "../jobs/page-rows.ts";
import { showRounds, thanksKey } from "./rules.ts";

/** One round (a chip). `id` null: the Erstgespräch shown before anything was written to it. */
export interface InterviewRound {
  id: number | null;
  name: string;
  /** The appointment's day ("YYYY-MM-DD"), its start ("HH:MM") and whether it was ticked off. */
  date: string | null;
  start: string | null;
  /** "HH:MM"; kept without a date. */
  end: string | null;
  completed: boolean;
  mode: InterviewMode;
  location: string;
  contactId: number | null;
  rating: number | null;
  reflection: string;
  /** "Dankesmail als Aufgabe" was used for this round. */
  thanksAdded: boolean;
}

/** A likely question (`question`) or the user's own question to them (`ask`). */
export interface InterviewItem {
  id: number;
  /** The round it belongs to; questions without one are the first round's (null while that is not saved). */
  round: number | null;
  kind: InterviewItemKind;
  prompt: string;
  /** The AI's hint; "" for the user's own questions. */
  tip: string;
  answer: string;
  prepared: boolean;
  /** false: an AI suggestion waiting under "Vorschläge". */
  selected: boolean;
  source: "user" | "ai";
  /** The job requirement an AI question is about (the browser shows its evidence). */
  requirement: string;
}

export interface InterviewView {
  /** At least one; the latest is shown first. */
  rounds: InterviewRound[];
  items: InterviewItem[];
  /** AI can prepare now ("Vorschläge holen"). */
  canAi: boolean;
  /** "Vorschläge holen": a run is queued or running; the last run failed with `error` (shown to the user once). */
  prep: PrepState;
  /** Berlin's day and time, so the phase reads the same on the server and in the browser. */
  now: { day: string; time: string };
}

/** The task's queue name and key (the worker's `tasks.ts` uses the same). */
export const PREP_TASK = "interview-prep";
export const prepKey = (jobId: number) => `${PREP_TASK}:${jobId}`;

/** Berlin's "YYYY-MM-DD" and "HH:MM" at `at`. */
export function berlinNow(at = new Date()): { day: string; time: string } {
  const text = at.toLocaleString("sv-SE", { timeZone: "Europe/Berlin", hour12: false });
  return { day: text.slice(0, 10), time: text.slice(11, 16) };
}

type Reader = Db | Tx;

/** The user's job id, or NotFoundError. */
export async function ownedJobId(db: Reader, ctx: Ctx, jobId: number): Promise<number> {
  const [job] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.id, jobId), eq(jobs.ownerId, ctx.user.id)));
  if (!job) throw new NotFoundError();
  return job.id;
}

/** The job's saved rounds, in position order. */
export function roundRows(db: Reader, jobId: number) {
  return db
    .select()
    .from(interviewRounds)
    .where(eq(interviewRounds.jobId, jobId))
    .orderBy(asc(interviewRounds.position), asc(interviewRounds.id));
}

/** The job's interview appointments and the rounds' thank-you tasks. */
export function appointmentRows(db: Reader, jobId: number) {
  return db
    .select({
      id: jobActions.id,
      dueDate: jobActions.dueDate,
      dueTime: jobActions.dueTime,
      completed: jobActions.completed,
      dismissed: jobActions.dismissed,
      isInterview: jobActions.isInterview,
      suggestionKey: jobActions.suggestionKey,
      title: jobActions.title,
    })
    .from(jobActions)
    .where(
      and(
        eq(jobActions.jobId, jobId),
        or(eq(jobActions.isInterview, true), like(jobActions.suggestionKey, "interview-thanks-%")),
      ),
    );
}

const hhmm = (time: string | null) => (time ? time.slice(0, 5) : null);

export interface PrepState {
  pending: boolean;
  /** The user's message when the latest run failed; "" otherwise. */
  error: string;
}

/**
 * The latest preparation of this job as the queue knows it (the queue is the truth): pending while
 * it waits or runs, its message when it failed. The task settles its queue job before it sends the live update. A
 * missing queue schema (no task was ever sent) reads as "nothing ran".
 */
export async function prepState(db: Db, jobId: number): Promise<PrepState> {
  try {
    const { rows } = await db.execute<{ state: string; message: string | null }>(
      sql`select state, output->>'message' as message from pgboss.job
          where name = ${PREP_TASK} and singleton_key = ${prepKey(jobId)}
          order by created_on desc limit 1`,
    );
    const [last] = rows;
    return {
      pending: Boolean(last && ["created", "retry", "active"].includes(last.state)),
      error: last?.state === "failed" ? (last.message ?? "") : "",
    };
  } catch {
    return { pending: false, error: "" };
  }
}

/** The Gespräch tab of the user's job `jobId`; NotFoundError for a missing or foreign job. */
export async function jobInterview(ctx: Ctx, jobId: number, { now = new Date() } = {}): Promise<InterviewView> {
  // The job's rows as the page reads them (features/jobs/page-rows.ts): rounds in position order, questions oldest
  // first, and of its tasks the appointments and the rounds' thank-you tasks.
  const [page, prep, status] = await Promise.all([
    jobPageRows(ctx, jobId),
    prepState(ctx.db, jobId),
    aiStatus(ctx, "interview_prep"),
  ]);
  if (!page) throw new NotFoundError();
  const { rounds, items } = page;
  const tasks = page.tasks.filter((task) => task.isInterview || task.suggestionKey.startsWith("interview-thanks-"));
  const shown = showRounds(
    rounds,
    tasks.filter((task) => task.isInterview),
  );
  const thanks = new Set(tasks.map((task) => task.suggestionKey));
  const first = shown[0]!.round?.id ?? null;
  return {
    rounds: shown.map(({ round, shown: task }) => ({
      id: round?.id ?? null,
      name: round?.name ?? "Erstgespräch",
      date: task?.dueDate ?? null,
      start: task?.dueDate ? hhmm(task.dueTime) : null,
      end: hhmm(round?.endTime ?? null),
      completed: task?.completed ?? false,
      mode: (round?.mode ?? "video") as InterviewMode,
      location: round?.location ?? "",
      contactId: round?.contactId ?? null,
      rating: round?.rating ?? null,
      reflection: round?.reflection ?? "",
      thanksAdded: round ? thanks.has(thanksKey(round.id)) : false,
    })),
    items: items.map((item) => ({
      id: item.id,
      round: item.roundId ?? first,
      kind: item.kind as InterviewItemKind,
      prompt: item.prompt,
      tip: item.tip,
      answer: item.answer,
      prepared: item.prepared,
      selected: item.selected,
      source: item.source as "user" | "ai",
      requirement: item.requirement,
    })),
    canAi: status.available,
    prep,
    now: berlinNow(now),
  };
}
