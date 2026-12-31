// "Vorschläge holen" in the Gespräch tab: one AI call with the
// writing context, the job's requirement names and the user's "Wie lief's?" notes from other jobs. Slow, so it is a
// keyed task (`interview-prep:<jobId>`): the page asks with `requestPrep`, shows the run as pending while the queue
// has it (queries.ts), and the live update (topic `job`) brings the suggestions or the failure.
//
// The task settles its own queue job (complete, or fail with the user's message) before it sends the live update, so
// the page that reloads on it already reads the outcome.
import { describeAiError } from "../../ai/errors.ts";
import { and, desc, eq, isNull, ne } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { getDb } from "../../db/client.ts";
import { interviewItems, interviewRounds, jobs, notes } from "../../db/schema/index.ts";
import { NotFoundError, parse, ValidationError } from "../../errors.ts";
import { notify } from "../../live/notify.ts";
import { defineTask, enqueue, getBoss } from "../../queue/boss.ts";
import { ANOTHER_RUNNING, NoAiError } from "../../ai/client.ts";
import { interviewPrep, type InterviewPrep } from "../../ai/tasks/interview-prep.ts";
import { ownerCtx } from "../analysis/pipeline.ts";
import { passung } from "../analysis/passung.ts";
import { writingContext } from "../documents/commands.ts";
import { ownedJob, writer } from "../documents/queries.ts";
import { casefold } from "../finder/match.ts";
import type { InterviewItemKind } from "../../../schemas/interview.ts";
import { prepRequest } from "../../../schemas/interview.ts";
import { ownedJobId, PREP_TASK, prepKey } from "./queries.ts";

export const PREP_FAILED = "Die KI-Anfrage ist fehlgeschlagen. Deine Eingaben bleiben erhalten.";
/** Requirement names the prompt lists, and reflections it reads (each cut to 500 characters). */
export const PREP_REQUIREMENTS = 40;
export const PREP_LESSONS = 5;

export interface PrepPayload {
  jobId: number;
  /** The round the suggestions are for; null: the first round (also while it is not saved). */
  round: number | null;
  /** Only likely questions, only questions to ask, or both (null). */
  kind: InterviewItemKind | null;
}

export const prepTask = defineTask<PrepPayload>({
  name: PREP_TASK,
  // A failure is shown to the user, who can ask again.
  retryLimit: 0,
  async handler(data, job) {
    await runPrep(data, job.id);
  },
});

/**
 * "Vorschläge holen" / "Mehr vorschlagen": queues the preparation for the round. NotFoundError for a missing or
 * foreign job or round; a second request while one waits is refused (the button is busy meanwhile).
 */
export async function requestPrep(ctx: Ctx, jobId: number, input: unknown): Promise<void> {
  const fields = parse(prepRequest, input);
  await ownedJobId(ctx.db, ctx, jobId);
  if (fields.round !== null) {
    const [round] = await ctx.db
      .select({ id: interviewRounds.id })
      .from(interviewRounds)
      .where(and(eq(interviewRounds.id, fields.round), eq(interviewRounds.jobId, jobId)));
    if (!round) throw new NotFoundError();
  }
  const payload: PrepPayload = { jobId, round: fields.round, kind: fields.kind ?? null };
  if ((await enqueue(prepTask, payload, { key: prepKey(jobId) })) === null)
    throw ValidationError.of("__all__", ANOTHER_RUNNING);
}

/** The user's message for a failed run: "no AI right now" as the AI layer says it, anything else in general. */
function failureMessage(error: unknown): string {
  if (error instanceof NoAiError) return error.message;
  console.warn("interview preparation failed", describeAiError(error));
  return PREP_FAILED;
}

/** Runs one preparation and settles its queue job (`queued`, the queue's id) before the page hears of it. */
export async function runPrep(payload: PrepPayload, queued?: string): Promise<void> {
  const db = getDb();
  const ctx = await ownerCtx(db, payload.jobId);
  let failure = "";
  if (ctx)
    try {
      await prepareInterview(ctx, payload);
    } catch (error) {
      failure = failureMessage(error);
    }
  if (queued) {
    const boss = await getBoss();
    if (failure) await boss.fail(PREP_TASK, queued, { message: failure });
    else await boss.complete(PREP_TASK, queued);
  }
  if (ctx) await notify(db, { userId: ctx.user.id, topic: "job", id: payload.jobId });
}

/** What the prompt gets besides the writing context: the requirement names (casefold-unique) and the lessons. */
async function prepInputs(ctx: Ctx, jobId: number) {
  const groups = (await passung(ctx, jobId))?.groups ?? [];
  // Keyed by the casefolded name: the first spelling's place, the last spelling's text.
  const requirements = new Map<string, string>();
  for (const group of groups) for (const skill of group.skills) requirements.set(casefold(skill.name), skill.name);
  // "Wie lief's?" from the user's other interviews, newest first.
  const reflections = await ctx.db
    .select({ text: interviewRounds.reflection })
    .from(interviewRounds)
    .innerJoin(jobs, eq(jobs.id, interviewRounds.jobId))
    .where(and(eq(jobs.ownerId, ctx.user.id), ne(jobs.id, jobId), ne(interviewRounds.reflection, "")))
    .orderBy(desc(interviewRounds.updatedAt), desc(interviewRounds.id))
    .limit(PREP_LESSONS);
  return { requirements, lessons: reflections.map((row) => [...row.text.trim()].slice(0, 500).join("")) };
}

/** The raw answer as the hidden AI note keeps it. */
export function prepNote(prep: InterviewPrep): string {
  const asked = prep.likely_questions.map((q) => `• ${q.question}\n  Tipp: ${q.tip}`).join("\n");
  const asks = prep.questions_to_ask.map((q) => `• ${q}`).join("\n");
  return `Fragen, die kommen könnten:\n${asked}\n\nFragen, die du stellen kannst:\n${asks}`;
}

interface Suggestion {
  kind: InterviewItemKind;
  prompt: string;
  tip: string;
  requirement: string;
}

/**
 * The new suggestions for a round: likely questions (with their tip and the requirement, kept only when it is one
 * of the job's) and questions to ask, filtered by `kind`; a question the round already has (same kind and text,
 * ignoring case and surrounding space) or one repeated in the answer is skipped.
 */
export function newSuggestions(
  prep: InterviewPrep,
  requirements: ReadonlyMap<string, string>,
  existing: readonly { kind: string; prompt: string }[],
  kind: InterviewItemKind | null,
): Suggestion[] {
  const known = new Set(existing.map((item) => `${item.kind}\n${casefold(item.prompt.trim())}`));
  const all: Suggestion[] = [
    ...prep.likely_questions.map((q) => ({
      kind: "question" as const,
      prompt: q.question,
      tip: q.tip,
      requirement: requirements.get(casefold(String(q.requirement ?? "").trim())) ?? "",
    })),
    ...prep.questions_to_ask.map((question) => ({ kind: "ask" as const, prompt: question, tip: "", requirement: "" })),
  ];
  const fresh: Suggestion[] = [];
  for (const item of all) {
    if (kind !== null && item.kind !== kind) continue;
    const prompt = item.prompt.trim();
    const key = `${item.kind}\n${casefold(prompt)}`;
    if (!prompt || known.has(key)) continue;
    known.add(key);
    fresh.push({ ...item, prompt, tip: item.tip.trim(), requirement: [...item.requirement].slice(0, 200).join("") });
  }
  return fresh;
}

/**
 * Asks the AI and stores the answer: the raw text as a hidden AI note, each new question as an unselected
 * suggestion of the round ("Vorschläge"). Existing questions, answers and tips are never touched. A round deleted
 * meanwhile gets nothing.
 */
export async function prepareInterview(ctx: Ctx, { jobId, round, kind }: PrepPayload): Promise<void> {
  const job = await ownedJob(ctx.db, ctx, jobId);
  const who = await writer(ctx.db, ctx);
  const [context, { requirements, lessons }] = await Promise.all([
    writingContext(ctx, job, who),
    prepInputs(ctx, jobId),
  ]);
  const prep = await interviewPrep(ctx, jobId, {
    context,
    requirements: [...requirements.values()].slice(0, PREP_REQUIREMENTS),
    lessons,
  });
  await ctx.db.transaction(async (tx) => {
    await ownedJob(tx, ctx, jobId, { lock: true });
    if (round !== null) {
      const [current] = await tx
        .select({ id: interviewRounds.id })
        .from(interviewRounds)
        .where(and(eq(interviewRounds.id, round), eq(interviewRounds.jobId, jobId)));
      if (!current) return;
    }
    const [note] = await tx
      .insert(notes)
      .values({ ownerId: ctx.user.id, jobId, text: prepNote(prep), source: "ai", isInterview: true })
      .returning({ id: notes.id });
    const existing = await tx
      .select({ kind: interviewItems.kind, prompt: interviewItems.prompt })
      .from(interviewItems)
      .where(
        and(
          eq(interviewItems.jobId, jobId),
          round === null ? isNull(interviewItems.roundId) : eq(interviewItems.roundId, round),
        ),
      );
    const fresh = newSuggestions(prep, requirements, existing, kind);
    if (fresh.length)
      await tx.insert(interviewItems).values(
        fresh.map((item) => ({
          jobId,
          roundId: round,
          kind: item.kind,
          prompt: item.prompt,
          tip: item.tip,
          requirement: item.requirement,
          source: "ai",
          sourceNoteId: note!.id,
          // Waits under "Vorschläge" until taken.
          selected: false,
        })),
      );
  });
}
