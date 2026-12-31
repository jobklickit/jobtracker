// Writes of notes: one set of commands for the job page's
// Notizen card, the Notizen page and, later, the Gespräch tab and MCP. Limits: 30 notes per job, 200 notes without a
// job (env LIMIT_NOTES_PER_JOB, LIMIT_LOOSE_NOTES_PER_USER), 5,000 characters of text (LIMIT_NOTE).
import { and, count, eq, isNull, sql } from "drizzle-orm";
import { noteAdd, noteEdit, noteRef } from "../../../schemas/notes.ts";
import type { Ctx } from "../../context.ts";
import { notes } from "../../db/schema/index.ts";
import { NotFoundError, parse, ValidationError } from "../../errors.ts";
import { idempotent, KEY_REUSED, type Tx } from "../../idempotency.ts";
import { checkCount, limit } from "../../limits.ts";
import { noteCard, ownedJob, visibleNotes, type NoteCard } from "./queries.ts";

/** A URL in a note: a new note with one is a link. */
export const URL_PATTERN = /https?:\/\/[^\s<>"']+/;

export function kindFor(text: string): "note" | "link" {
  return URL_PATTERN.test(text) ? "link" : "note";
}

/** Serialises a user's note creations and moves, so the count limits cannot race (old: select_for_update on the user). */
async function lockUser(tx: Tx, ctx: Ctx): Promise<void> {
  await tx.execute(sql`select 1 from users where id = ${ctx.user.id} for no key update`);
}

/** Throws (on `field`) when the job, or the user's notes without a job, are full. */
async function checkRoom(tx: Tx, ctx: Ctx, jobId: number | null, field: string): Promise<void> {
  if (jobId === null) {
    const [row] = await tx
      .select({ n: count() })
      .from(notes)
      .where(and(eq(notes.ownerId, ctx.user.id), isNull(notes.jobId)));
    checkCount(row?.n ?? 0, "LOOSE_NOTES_PER_USER", "Notizen ohne Zuordnung", field);
  } else {
    await ownedJob(tx, ctx, jobId, { lock: true });
    const [row] = await tx.select({ n: count() }).from(notes).where(eq(notes.jobId, jobId));
    checkCount(row?.n ?? 0, "NOTES_PER_JOB", "Notizen pro Stelle", field);
  }
}

export interface Added {
  note: NoteCard;
  /** A retry with the same key: the note saved before (no new one). */
  replayed: boolean;
}

/**
 * A new note: on a job (`job`), or without one ("ohne Zuordnung"). Text and title are stored trimmed; a URL in the
 * text makes it a link. `key` makes a retry return the note saved before, even at the limit (server/idempotency.ts);
 * a retry with a changed text or title applies it to that note (the old job page did "replay, then PATCH").
 * `interview` marks a note written in the Gespräch tab; `source` "ai" one an AI assistant wrote (MCP `add_note`).
 */
export async function addNote(
  ctx: Ctx,
  input: unknown,
  { interview = false, source = "user" }: { interview?: boolean; source?: "user" | "ai" } = {},
): Promise<Added> {
  const fields = parse(noteAdd(limit("NOTE")), input);
  const text = fields.text.trim();
  const title = fields.title.trim();
  const { result, replayed } = await idempotent<{ id: number }>(
    ctx,
    { key: fields.key, operation: "notes.add", payload: { job: fields.job, title, text, interview } },
    async (tx) => {
      await lockUser(tx, ctx);
      await checkRoom(tx, ctx, fields.job, "text");
      const [row] = await tx
        .insert(notes)
        .values({
          ownerId: ctx.user.id,
          jobId: fields.job,
          kind: kindFor(text),
          title,
          text,
          source,
          isInterview: interview,
        })
        .returning({ id: notes.id });
      return { id: row!.id };
    },
    {
      async changed(stored, tx) {
        const [note] = await tx
          .select({ jobId: notes.jobId, isInterview: notes.isInterview })
          .from(notes)
          .where(and(eq(notes.id, stored.id), visibleNotes(ctx)))
          .for("update");
        if (!note) throw new NotFoundError();
        if (note.jobId !== fields.job || note.isInterview !== interview) throw ValidationError.of("key", KEY_REUSED);
        await tx
          .update(notes)
          .set({ title, text, kind: kindFor(text) })
          .where(eq(notes.id, stored.id));
        return stored;
      },
    },
  );
  return { note: await noteCard(ctx.db, ctx, result.id), replayed };
}

/** Where an edit or delete may reach: any visible note of the user, or (job page) only the user's notes on one job. */
export interface NoteScope {
  jobId?: number;
}

function scoped(ctx: Ctx, id: number, { jobId }: NoteScope) {
  return and(
    eq(notes.id, id),
    visibleNotes(ctx),
    jobId === undefined ? undefined : and(eq(notes.jobId, jobId), eq(notes.source, "user")),
  );
}

/**
 * Changes a note; only the fields given change. Text is kept as typed (whitespace only becomes empty: the note then
 * leaves the lists), the title is trimmed. Moving it to another job or to "ohne Zuordnung" checks that target's
 * limit (error on `job`). Answers the note as a card, or null when the edit left it blank.
 */
export async function editNote(ctx: Ctx, input: unknown, scope: NoteScope = {}): Promise<NoteCard | null> {
  const fields = parse(noteEdit(limit("NOTE")), input);
  await ctx.db.transaction(async (tx) => {
    const moving = fields.job !== undefined;
    if (moving) await lockUser(tx, ctx);
    const [note] = await tx
      .select({ jobId: notes.jobId })
      .from(notes)
      .where(scoped(ctx, fields.id, scope))
      .for("update");
    if (!note) throw new NotFoundError();
    const changes: Partial<typeof notes.$inferInsert> = {};
    if (fields.job !== undefined && fields.job !== note.jobId) {
      await checkRoom(tx, ctx, fields.job, "job");
      changes.jobId = fields.job;
    }
    if (fields.text !== undefined) changes.text = fields.text.trim() ? fields.text : "";
    if (fields.title !== undefined) changes.title = fields.title.trim();
    if (fields.pinned !== undefined) changes.pinned = fields.pinned;
    if (Object.keys(changes).length) await tx.update(notes).set(changes).where(eq(notes.id, fields.id));
  });
  // A note emptied by this edit (no text, no title) has left every list.
  return noteCard(ctx.db, ctx, fields.id).catch((error: unknown) => {
    if (error instanceof NotFoundError) return null;
    throw error;
  });
}

/** Deletes a note. */
export async function deleteNote(ctx: Ctx, input: unknown, scope: NoteScope = {}): Promise<{ deleted: number }> {
  const { id } = parse(noteRef, input);
  const deleted = await ctx.db
    .delete(notes)
    .where(scoped(ctx, id, scope))
    .returning({ id: notes.id });
  if (!deleted.length) throw new NotFoundError();
  return { deleted: id };
}
