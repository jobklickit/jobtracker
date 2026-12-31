// The Gespräch tab's writes: questions, answers,
// rounds with their appointment, the thank-you task and the interview notes. Each command takes the job from the
// page it is on; a question, round or contact of another job or user is a NotFoundError. Every write locks the job
// first, so two writes of one job run one after the other.
//
// The appointment is a planner task (`is_interview`, category "interview", reminder the day before), so reminders,
// the calendar feed and Aufgaben keep working; the round adds the end, the kind and the place.
import { and, count, eq, isNull, sql } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { contacts, interviewItems, interviewRounds, jobActions, jobs } from "../../db/schema/index.ts";
import { NotFoundError, parse, ValidationError } from "../../errors.ts";
import { idempotent, type Tx } from "../../idempotency.ts";
import { checkCount, limit } from "../../limits.ts";
import { addDays } from "../../../schemas/planner.ts";
import { itemAnswer, itemCreate, itemRef, itemState, roundRequest, roundSave } from "../../../schemas/interview.ts";
import { berlinToday } from "../jobs/rules.ts";
import { addNote, type Added } from "../notes/commands.ts";
import { reminderMoved } from "../planner/rules.ts";
import { appointmentRows, roundRows } from "./queries.ts";
import { endsBeforeStart, roundName, showRounds, THANKS, thanksKey } from "./rules.ts";

export const SAVED = "Gespeichert";
export const NOT_THIS_JOB = "Diese Person gehört nicht zu dieser Bewerbung.";
export const END_BEFORE_START = "Das Ende liegt vor dem Beginn.";
export const NOTE_EMPTY = "Bitte Text eingeben.";

type Round = typeof interviewRounds.$inferSelect;
type Task = typeof jobActions.$inferSelect;

/** The user's job, locked for the write. */
async function lockJob(tx: Tx, ctx: Ctx, jobId: number): Promise<void> {
  const [job] = await tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.id, jobId), eq(jobs.ownerId, ctx.user.id)))
    .for("update");
  if (!job) throw new NotFoundError();
}

/** The job's question `id`, locked. */
async function lockItem(tx: Tx, jobId: number, id: number) {
  const [item] = await tx
    .select()
    .from(interviewItems)
    .where(and(eq(interviewItems.id, id), eq(interviewItems.jobId, jobId)))
    .for("update");
  if (!item) throw new NotFoundError();
  return item;
}

/** The rounds as shown: each with the appointment it shows. */
async function shownRounds(tx: Tx, jobId: number) {
  const rounds = await roundRows(tx, jobId);
  const tasks = await appointmentRows(tx, jobId);
  return showRounds(
    rounds,
    tasks.filter((task) => task.isInterview),
  );
}

/**
 * The round an edit is for (`roundId` null: the first), saved first when it is the implicit Erstgespräch, with the
 * appointment it shows linked. Returns the round and that appointment, locked.
 */
async function roundForWrite(tx: Tx, ctx: Ctx, jobId: number, roundId: number | null) {
  const rounds = await shownRounds(tx, jobId);
  const entry = roundId === null ? rounds[0]! : rounds.find(({ round }) => round?.id === roundId);
  if (!entry) throw new NotFoundError();
  let round = entry.round;
  const shownId = entry.shown?.id ?? null;
  if (!round)
    round = (
      await tx
        .insert(interviewRounds)
        .values({ jobId, name: roundName(0), position: 0, appointmentId: shownId })
        .returning()
    )[0]!;
  else if (shownId !== null && round.appointmentId !== shownId)
    round = (
      await tx
        .update(interviewRounds)
        .set({ appointmentId: shownId, updatedAt: new Date() })
        .where(eq(interviewRounds.id, round.id))
        .returning()
    )[0]!;
  let task: Task | null = null;
  if (shownId !== null)
    [task = null] = await tx
      .select()
      .from(jobActions)
      .where(and(eq(jobActions.id, shownId), eq(jobActions.ownerId, ctx.user.id)))
      .for("update");
  return { round: round!, task };
}

/** The round a new question is for: null is the first round (also while it is not saved); another job's is 404. */
async function itemRound(tx: Tx, jobId: number, roundId: number | null): Promise<number | null> {
  if (roundId === null) return null;
  const [round] = await tx
    .select({ id: interviewRounds.id })
    .from(interviewRounds)
    .where(and(eq(interviewRounds.id, roundId), eq(interviewRounds.jobId, jobId)));
  if (!round) throw new NotFoundError();
  return round.id;
}

/**
 * "Eigene Frage hinzufügen": the user's own question for the round. The same question already in that round is
 * answered instead (a suggestion with that text is taken), so typing a suggestion's text never doubles it. `key`
 * makes a retry answer the question saved before (server/idempotency.ts). At most INTERVIEW_ITEMS_PER_JOB.
 */
export async function createItem(ctx: Ctx, jobId: number, input: unknown): Promise<{ id: number; replayed: boolean }> {
  const fields = parse(itemCreate(limit("TEXT")), input);
  const { result, replayed } = await idempotent<{ id: number }>(
    ctx,
    {
      key: fields.key,
      operation: "interview.item",
      payload: { jobId, round: fields.round, kind: fields.kind, prompt: fields.prompt },
    },
    async (tx) => {
      await lockJob(tx, ctx, jobId);
      const round = await itemRound(tx, jobId, fields.round);
      const [existing] = await tx
        .select()
        .from(interviewItems)
        .where(
          and(
            eq(interviewItems.jobId, jobId),
            round === null ? isNull(interviewItems.roundId) : eq(interviewItems.roundId, round),
            eq(interviewItems.kind, fields.kind),
            eq(interviewItems.prompt, fields.prompt),
          ),
        )
        .limit(1);
      if (existing) {
        if (!existing.selected)
          await tx
            .update(interviewItems)
            .set({ selected: true, updatedAt: new Date() })
            .where(eq(interviewItems.id, existing.id));
        return { id: existing.id };
      }
      const [{ n }] = (await tx.select({ n: count() }).from(interviewItems).where(eq(interviewItems.jobId, jobId))) as [
        { n: number },
      ];
      checkCount(n, "INTERVIEW_ITEMS_PER_JOB", "Fragen");
      const [row] = await tx
        .insert(interviewItems)
        .values({ jobId, roundId: round, kind: fields.kind, prompt: fields.prompt, source: "user" })
        .returning({ id: interviewItems.id });
      return { id: row!.id };
    },
  );
  return { id: result.id, replayed };
}

/** "Als vorbereitet markieren" / "✓ Vorbereitet", and taking a suggestion (or putting it back). */
export async function setItemState(ctx: Ctx, jobId: number, input: unknown): Promise<void> {
  const fields = parse(itemState, input);
  await ctx.db.transaction(async (tx) => {
    await lockJob(tx, ctx, jobId);
    await lockItem(tx, jobId, fields.id);
    await tx
      .update(interviewItems)
      .set({ [fields.flag]: fields.value, updatedAt: new Date() })
      .where(eq(interviewItems.id, fields.id));
  });
}

/** "Entfernen": the question with its notes. */
export async function deleteItem(ctx: Ctx, jobId: number, input: unknown): Promise<void> {
  const { id } = parse(itemRef, input);
  await ctx.db.transaction(async (tx) => {
    await lockJob(tx, ctx, jobId);
    await lockItem(tx, jobId, id);
    await tx.delete(interviewItems).where(eq(interviewItems.id, id));
  });
}

/** The answer notes, saved while typing (stored trimmed). */
export async function saveAnswer(ctx: Ctx, jobId: number, input: unknown): Promise<void> {
  const fields = parse(itemAnswer(limit("TEXT")), input);
  await ctx.db.transaction(async (tx) => {
    await lockJob(tx, ctx, jobId);
    await lockItem(tx, jobId, fields.id);
    await tx
      .update(interviewItems)
      .set({ answer: fields.answer, updatedAt: new Date() })
      .where(eq(interviewItems.id, fields.id));
  });
}

/**
 * "+ Weitere Runde": saves the implicit Erstgespräch first, then adds the next round (Fachgespräch, Runde 3 …) after
 * the last. At most INTERVIEW_ROUNDS_PER_JOB.
 */
export async function createRound(ctx: Ctx, jobId: number): Promise<{ id: number }> {
  return ctx.db.transaction(async (tx) => {
    await lockJob(tx, ctx, jobId);
    const shown = await shownRounds(tx, jobId);
    if (!shown[0]!.round) await roundForWrite(tx, ctx, jobId, null);
    const [{ n }] = (await tx.select({ n: count() }).from(interviewRounds).where(eq(interviewRounds.jobId, jobId))) as [
      { n: number },
    ];
    checkCount(n, "INTERVIEW_ROUNDS_PER_JOB", "Gesprächsrunden");
    const last = Math.max(...shown.map(({ round }) => round?.position ?? 0));
    const [row] = await tx
      .insert(interviewRounds)
      .values({ jobId, name: roundName(shown.length), position: last + 1 })
      .returning({ id: interviewRounds.id });
    return { id: row!.id };
  });
}

/**
 * A round's fields from the date sheet or "Wie lief's?". A date creates the round's appointment
 * task or moves it (a moved day makes a ticked-off appointment open again; a deleted one shows again); an empty date
 * removes it (a ticked-off one stays in the planner). Renaming the round renames the task when it still had the old
 * name. The contact must be one of the job's; the end must be after the start.
 */
export async function saveRound(ctx: Ctx, jobId: number, input: unknown): Promise<{ id: number }> {
  const fields = parse(roundSave(limit("NOTE")), input);
  return ctx.db.transaction(async (tx) => {
    await lockJob(tx, ctx, jobId);
    const { round, task: shown } = await roundForWrite(tx, ctx, jobId, fields.round);
    const change: Partial<Round> = { updatedAt: new Date() };
    if (fields.contact !== undefined) {
      if (fields.contact !== null) {
        const [contact] = await tx
          .select({ id: contacts.id })
          .from(contacts)
          .where(and(eq(contacts.id, fields.contact), eq(contacts.jobId, jobId)));
        if (!contact) throw ValidationError.of("__all__", NOT_THIS_JOB);
      }
      change.contactId = fields.contact;
    }
    if (fields.name !== undefined) change.name = fields.name;
    if (fields.mode !== undefined) change.mode = fields.mode;
    if (fields.location !== undefined) change.location = fields.location;
    if (fields.rating !== undefined) change.rating = fields.rating;
    if (fields.reflection !== undefined) change.reflection = fields.reflection;
    if (fields.end !== undefined) change.endTime = fields.end;
    const name = change.name ?? round.name;

    let task = shown;
    if (fields.date === null) {
      if (task && !task.completed) await tx.delete(jobActions).where(eq(jobActions.id, task.id));
      task = null;
      change.appointmentId = null;
    } else if (fields.date !== undefined && !task) {
      [task] = (await tx
        .insert(jobActions)
        .values({
          ownerId: ctx.user.id,
          jobId,
          title: name,
          dueDate: fields.date,
          dueTime: fields.start ?? null,
          isInterview: true,
          category: "interview",
          remind: "before",
        })
        .returning()) as [Task];
    } else if (task) {
      const next: Task = { ...task, title: task.title === round.name ? name : task.title };
      if (fields.date !== undefined) {
        // A moved appointment is upcoming again; a deleted one comes back.
        if (task.dueDate !== fields.date) next.completed = false;
        next.dismissed = false;
        next.dueDate = fields.date;
        if (fields.start !== undefined) next.dueTime = fields.start;
      }
      const moved = reminderMoved(task, next) && task.remindedAt !== null;
      await tx
        .update(jobActions)
        .set({
          title: next.title,
          completed: next.completed,
          dismissed: next.dismissed,
          dueDate: next.dueDate,
          dueTime: next.dueTime,
          ...(moved ? { remindedAt: null } : {}),
        })
        .where(eq(jobActions.id, task.id));
      task = next;
    }
    if (task) change.appointmentId = task.id;
    const end = change.endTime !== undefined ? change.endTime : round.endTime;
    if (task && endsBeforeStart(task.dueTime, end)) throw ValidationError.of("__all__", END_BEFORE_START);
    await tx.update(interviewRounds).set(change).where(eq(interviewRounds.id, round.id));
    return { id: round.id };
  });
}

/**
 * Deletes a round with its questions and its open appointment (a ticked-off one stays in the planner's history).
 * Deleting the first round also deletes the questions without a round. Only saved rounds can be deleted.
 */
export async function deleteRound(ctx: Ctx, jobId: number, input: unknown): Promise<void> {
  const { round: id } = parse(roundRequest, input);
  if (id === null) throw new NotFoundError();
  await ctx.db.transaction(async (tx) => {
    await lockJob(tx, ctx, jobId);
    const rounds = await roundRows(tx, jobId);
    const current = rounds.find((round) => round.id === id);
    if (!current) throw new NotFoundError();
    if (current.appointmentId !== null)
      await tx.delete(jobActions).where(and(eq(jobActions.id, current.appointmentId), eq(jobActions.completed, false)));
    if (current.id === rounds[0]!.id)
      await tx.delete(interviewItems).where(and(eq(interviewItems.jobId, jobId), isNull(interviewItems.roundId)));
    await tx.delete(interviewRounds).where(eq(interviewRounds.id, current.id));
  });
}

/** "Dankesmail als Aufgabe": one task "Dankesmail schicken" due tomorrow for the round; a second click adds none. */
export async function addThanks(ctx: Ctx, jobId: number, input: unknown, { now = new Date() } = {}): Promise<void> {
  const { round: id } = parse(roundRequest, input);
  await ctx.db.transaction(async (tx) => {
    await lockJob(tx, ctx, jobId);
    const { round } = await roundForWrite(tx, ctx, jobId, id);
    await tx
      .insert(jobActions)
      .values({
        ownerId: ctx.user.id,
        jobId,
        title: THANKS.title,
        category: "followup",
        dueDate: addDays(berlinToday(now), THANKS.days),
        suggestionKey: thanksKey(round.id),
      })
      .onConflictDoNothing({
        target: [jobActions.jobId, jobActions.suggestionKey],
        where: sql`${jobActions.suggestionKey} <> ''`,
      });
  });
}

/**
 * "Notiz hinzufügen" under "Notizen zum Gespräch": a note on the job marked as written in the Gespräch tab (it is
 * listed under Aufgaben & Notizen too). Editing and deleting it are the Notizen card's commands.
 */
export async function addInterviewNote(ctx: Ctx, jobId: number, input: unknown): Promise<Added> {
  const fields = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (typeof fields.text !== "string" || !fields.text.trim()) throw ValidationError.of("text", NOTE_EMPTY);
  return addNote(ctx, { text: fields.text, key: fields.key, job: String(jobId), title: "" }, { interview: true });
}
