// Reads of notes: the job page's Notizen card
// and the Notizen page. Every read is scoped to the signed-in user; a job of someone else is a 404.
import { and, desc, eq, isNull, not, type SQL } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import type { Db } from "../../db/client.ts";
import { jobs, notes } from "../../db/schema/index.ts";
import { NotFoundError } from "../../errors.ts";
import type { Tx } from "../../idempotency.ts";
import { jobPageRows } from "../jobs/page-rows.ts";
import { berlinToday } from "../jobs/rules.ts";

/** A note on the job page's Notizen card. */
export interface JobNote {
  id: number;
  text: string;
  createdAt: Date;
  pinned: boolean;
  /** Written in the Gespräch tab: the meta line says ", Gespräch". */
  isInterview: boolean;
}

/** The job a note on the Notizen page is filed under. */
export interface NoteJob {
  id: number;
  company: string;
  title: string;
}

/** A card on the Notizen page. Tags and the link are read from title and text by the page (features/notes/tags.ts). */
export interface NoteCard {
  id: number;
  kind: "note" | "link";
  title: string;
  text: string;
  pinned: boolean;
  createdAt: Date;
  isInterview: boolean;
  job: NoteJob | null;
}

export interface NotesPage {
  /** Pinned first, then newest. */
  notes: NoteCard[];
  /** The user's active (not archived) jobs, newest first: "Zuordnen" and "Gehört zu". */
  jobs: NoteJob[];
  /** Berlin's "YYYY-MM-DD", for "heute" / "gestern" on the cards. */
  today: string;
}

/**
 * The notes a user can see and change: their own, without the raw AI interview preparation (hidden everywhere) and
 * without blank ones (empty text and title).
 */
export function visibleNotes(ctx: Ctx): SQL {
  return and(
    eq(notes.ownerId, ctx.user.id),
    not(and(eq(notes.isInterview, true), eq(notes.source, "ai"))!),
    not(and(eq(notes.text, ""), eq(notes.title, ""))!),
  )!;
}

/** The job, if it is the user's (archived ones included); a missing or foreign job throws NotFoundError. */
export async function ownedJob(db: Db | Tx, ctx: Ctx, jobId: number, { lock = false } = {}) {
  const query = db
    .select({ id: jobs.id, company: jobs.company, title: jobs.title })
    .from(jobs)
    .where(and(eq(jobs.id, jobId), eq(jobs.ownerId, ctx.user.id)));
  const [job] = lock ? await query.for("update") : await query;
  if (!job) throw new NotFoundError();
  return job;
}

/**
 * The job page's Notizen card: the user's own notes (not AI) with text, pinned first, then newest. Read with the
 * page's other rows (features/jobs/page-rows.ts).
 */
export async function jobNotes(ctx: Ctx, jobId: number): Promise<JobNote[]> {
  const page = await jobPageRows(ctx, jobId);
  if (!page) throw new NotFoundError();
  return page.notes.map(({ id, text, createdAt, pinned, isInterview }) => ({
    id,
    text,
    createdAt,
    pinned,
    isInterview,
  }));
}

const CARD = {
  id: notes.id,
  kind: notes.kind,
  title: notes.title,
  text: notes.text,
  pinned: notes.pinned,
  createdAt: notes.createdAt,
  isInterview: notes.isInterview,
  jobId: jobs.id,
  company: jobs.company,
  jobTitle: jobs.title,
};

interface CardRow {
  id: number;
  kind: string;
  title: string;
  text: string;
  pinned: boolean;
  createdAt: Date;
  isInterview: boolean;
  jobId: number | null;
  company: string | null;
  jobTitle: string | null;
}

function card({ jobId, company, jobTitle, kind, ...note }: CardRow): NoteCard {
  return {
    ...note,
    kind: kind === "link" ? "link" : "note",
    job: jobId === null ? null : { id: jobId, company: company ?? "", title: jobTitle ?? "" },
  };
}

/** One note as a Notizen card, if the user can see it. */
export async function noteCard(db: Db | Tx, ctx: Ctx, id: number): Promise<NoteCard> {
  const [row] = await db
    .select(CARD)
    .from(notes)
    .leftJoin(jobs, eq(jobs.id, notes.jobId))
    .where(and(eq(notes.id, id), visibleNotes(ctx)));
  if (!row) throw new NotFoundError();
  return card(row);
}

/** The Notizen page: every note of the user, filed under a job or "ohne Zuordnung", and the jobs to file under. */
export async function notesPage(ctx: Ctx, now = new Date()): Promise<NotesPage> {
  const [rows, active] = await Promise.all([
    ctx.db
      .select(CARD)
      .from(notes)
      .leftJoin(jobs, eq(jobs.id, notes.jobId))
      .where(visibleNotes(ctx))
      .orderBy(desc(notes.pinned), desc(notes.createdAt), desc(notes.id)),
    ctx.db
      .select({ id: jobs.id, company: jobs.company, title: jobs.title })
      .from(jobs)
      .where(and(eq(jobs.ownerId, ctx.user.id), isNull(jobs.archivedAt)))
      .orderBy(desc(jobs.createdAt), desc(jobs.id)),
  ]);
  return { notes: rows.map(card), jobs: active, today: berlinToday(now) };
}
