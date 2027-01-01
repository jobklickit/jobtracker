// Entdecken's writes: searching, loading more, and a suggestion's
// lifecycle: open → take (it becomes a job and the row goes) or dismiss (kept hidden so it never returns) →
// restore (open again) or reset (all dismissed forgotten; searches may bring them back).
import { and, count, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { dismissInput, idInput, moreInput, refineInput, searchInput, takeInput } from "../../../schemas/finder.ts";
import { aiFailureMessage, describeAiError } from "../../ai/errors.ts";
import type { Ctx } from "../../context.ts";
import { notes, searchAgents, suggestions } from "../../db/schema/index.ts";
import { parse, ValidationError } from "../../errors.ts";
import { HttpError } from "../../integrations/http.ts";
import { checkCount, limit, tooLong } from "../../limits.ts";
import { saveJob } from "../jobs/intake.ts";
import { kindFor } from "../notes/commands.ts";
import { requestCommute, type CommuteAnswer } from "./commute.ts";
import { markGlancePending } from "./glance.ts";
import { handOf, INVALID, refinedWish, type FinderQuery } from "./rules.ts";
import { advanceSearch, loadMore, rememberSearch, runSearch, type SearchResult, type SentSearch } from "./search.ts";
import { enqueueGlance, enqueueSuggestionCommute } from "./tasks.ts";

const NOT_YOU = "An deiner Eingabe liegt es nicht.";
export const SEARCH_FAILED = `Die Jobsuche ist gerade gestört. ${NOT_YOU} Bitte versuch es in ein paar Minuten noch einmal.`;
export const SEARCH_SLOW = `Die Suche hat zu lange gedauert und wurde abgebrochen. ${NOT_YOU} Bitte versuch es in ein paar Minuten noch einmal.`;
export const SEARCH_BUSY = "Die Jobsuche ist gerade ausgelastet. Bitte versuch es in einer Minute noch einmal.";
export const SEARCH_REFUSED =
  "Die Jobsuche hat deine Filter nicht angenommen. Bitte ändere den Suchtext oder nimm einen Filter weg.";
export const SEARCH_NO_AI_ANSWER =
  "Die KI konnte deine Suche gerade nicht auswerten. Bitte versuch es in ein paar Minuten noch einmal.";
export const MORE_FAILED = "Weitere Stellen ließen sich gerade nicht laden. Bitte versuche es erneut.";
export const SEARCH_FIRST = "Erst suchen, dann weitere laden.";
export const ALREADY_DONE = "Diese Stelle ist schon erledigt.";
export const GONE = "Diese Stelle gibt es nicht mehr.";
export const NEEDS_REFINEMENT = "Schreib, was an der Suche anders sein soll.";

export interface SearchAnswer {
  notice: string;
  search: SentSearch;
}

/** Why a search failed and what to do now. An HttpError is the job database's; a timeout is its or the AI's. */
export function searchFailure(error: unknown, fallback = SEARCH_FAILED): string {
  if (error instanceof HttpError) {
    if (error.status === 422) return SEARCH_REFUSED;
    return error.status === 429 || error.status === 503 ? SEARCH_BUSY : fallback;
  }
  const name = error instanceof Error ? error.name : "";
  if (name === "TimeoutError") return SEARCH_SLOW;
  return aiFailureMessage(error, name.startsWith("AI_") ? SEARCH_NO_AI_ANSWER : fallback);
}

/** A refusal on the search box; anything else (job database, AI provider) says why it failed. */
async function onWish<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ValidationError) throw new ValidationError({ wish: Object.values(error.fields).flat() });
    console.error("Job search failed", describeAiError(error));
    throw ValidationError.of("wish", searchFailure(error));
  }
}

function handFrom(value: unknown): FinderQuery {
  const hand = handOf(value);
  if (hand === null) throw ValidationError.of("wish", INVALID);
  return hand;
}

/** Keeps the search on the profile and words the outcome ("N Treffer, M neu zum Auswählen."). */
async function answer(ctx: Ctx, result: SearchResult, wish: string | null): Promise<SearchAnswer> {
  const kept = await rememberSearch(ctx, result, wish);
  const { created, known, ...sent } = result;
  // A filters-only search: its filters are still the ones the AI built (or not).
  const search: SentSearch = { ...sent, ai: sent.ai ?? Boolean(kept.ai) };
  if (!sent.matches)
    // The job database's hints: an employer it doesn't know under that name, a text filter matching whole words.
    return {
      notice: ["Keine passenden Stellen gefunden. Versuch es mit weniger Filtern.", ...sent.hints].join(" "),
      search,
    };
  let notice = `${sent.matches} Treffer, ${created} neu zum Auswählen.`;
  if (known) notice += ` ${known} der besten kennst du schon: offen zum Auswählen, gespeichert oder unter „Verworfen“.`;
  return { notice, search };
}

/** "Suchen": the words (AI, or the words as they are), or a job-database query string as it is; hand-set on top. */
export async function search(ctx: Ctx, input: unknown): Promise<SearchAnswer> {
  const { wish, filters, hand: rawHand } = parse(searchInput, input);
  return onWish(async () => {
    const hand = handFrom(rawHand);
    const result = await runSearch(ctx, { wish, filters, hand });
    return answer(ctx, result, filters !== null && !wish ? null : wish);
  });
}

/** The AI's question answered, or the search refined in words: the AI rebuilds it ("Außerdem: …"). AI required. */
export async function refine(ctx: Ctx, input: unknown): Promise<SearchAnswer> {
  const { wish, refinements, hand: rawHand } = parse(refineInput, input);
  return onWish(async () => {
    const hand = handFrom(rawHand);
    const said = (Array.isArray(refinements) ? refinements : [])
      .map((x) => String(x).trim().slice(0, 300))
      .filter(Boolean);
    if (!said.length) throw ValidationError.of("wish", NEEDS_REFINEMENT);
    const result = await runSearch(ctx, { wish: refinedWish(wish, said.slice(-8)), needAi: true, hand });
    return answer(ctx, result, wish);
  });
}

/** "N weitere laden": the last search's next new hits (`query` as the search answer sent it, `offset`). */
export async function more(ctx: Ctx, input: unknown): Promise<{ notice: string; offset: number; matches: number }> {
  const fields = parse(moreInput, input);
  const query = fields.query;
  const rawOffset = fields.offset ?? 0;
  const offset = Number.parseInt(String(rawOffset || 0), 10);
  if (!query || typeof query !== "object" || Array.isArray(query) || !Object.keys(query).length || Number.isNaN(offset))
    throw ValidationError.of("__all__", SEARCH_FIRST);
  let result;
  try {
    result = await loadMore(ctx, query as FinderQuery, Math.max(0, offset));
    await advanceSearch(ctx, query as FinderQuery, { offset: result.offset, matches: result.matches });
  } catch (error) {
    console.error("Loading more hits failed", error);
    throw ValidationError.of("__all__", searchFailure(error, MORE_FAILED));
  }
  let notice = result.created
    ? `${result.created} weitere zum Auswählen.`
    : "Keine weiteren neuen Stellen für diese Suche.";
  if (result.known) notice += ` ${result.known} davon kennst du schon.`;
  return { notice, offset: result.offset, matches: result.matches };
}

/** The old endpoint answered every refusal of a suggestion operation as a form-wide message. */
async function onAll<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ValidationError && Object.keys(error.fields).some((k) => k !== "__all__"))
      throw new ValidationError({ __all__: Object.values(error.fields).flat() });
    throw error;
  }
}

const ownOpen = (ctx: Ctx, id: number) =>
  and(eq(suggestions.id, id), eq(suggestions.ownerId, ctx.user.id), isNull(suggestions.dismissedAt));

/**
 * "Merken": saves the suggestion as a job (fetched in the background), adds the note typed on the card, counts it
 * as kept for its agent and deletes the row; the saved job keeps it out of later searches. Returns the job's id.
 */
export async function take(ctx: Ctx, input: unknown): Promise<{ notice: string; jobId: number }> {
  const { id, note } = parse(takeInput, input);
  const [suggestion] = id === null ? [] : await ctx.db.select().from(suggestions).where(ownOpen(ctx, id));
  if (!suggestion) throw ValidationError.of("__all__", ALREADY_DONE);
  const saved = await onAll(() =>
    saveJob(
      ctx,
      {
        mode: "link",
        source: "link",
        url: suggestion.url,
        title: suggestion.title,
        company: suggestion.company,
        location: suggestion.location,
      },
      {
        async within(tx, { id: jobId }) {
          const gone = await tx
            .delete(suggestions)
            .where(ownOpen(ctx, suggestion.id))
            .returning({ agentId: suggestions.agentId });
          // Taken meanwhile (another tab): nothing is saved twice.
          if (!gone.length) throw ValidationError.of("__all__", ALREADY_DONE);
          if (note) {
            const max = limit("NOTE");
            if (note.length > max) throw ValidationError.of("__all__", tooLong("Die Notiz", max));
            const [row] = await tx.select({ n: count() }).from(notes).where(eq(notes.jobId, jobId));
            checkCount(row?.n ?? 0, "NOTES_PER_JOB", "Notizen pro Stelle");
            await tx.insert(notes).values({ ownerId: ctx.user.id, jobId, kind: kindFor(note), text: note });
          }
          const agentId = gone[0]!.agentId;
          if (agentId !== null)
            await tx
              .update(searchAgents)
              .set({ kept: sql`${searchAgents.kept} + 1` })
              .where(eq(searchAgents.id, agentId));
        },
      },
    ),
  );
  return { notice: "Zu deinen Bewerbungen hinzugefügt.", jobId: saved.id };
}

/** "Verwerfen": hidden so it never returns; an optional reason feeds the AI's next searches. */
export async function dismiss(ctx: Ctx, input: unknown): Promise<void> {
  const { id, reason } = parse(dismissInput, input);
  const done =
    id === null
      ? []
      : await ctx.db
          .update(suggestions)
          .set({ dismissedAt: new Date(), dismissReason: reason })
          .where(ownOpen(ctx, id))
          .returning({ id: suggestions.id });
  if (!done.length) throw ValidationError.of("__all__", ALREADY_DONE);
}

/** "Was hat nicht gepasst?" after discarding. */
export async function giveReason(ctx: Ctx, input: unknown): Promise<void> {
  const { id, reason } = parse(dismissInput, input);
  if (!reason) throw ValidationError.of("reason", "Bitte einen Grund angeben.");
  const done =
    id === null
      ? []
      : await ctx.db
          .update(suggestions)
          .set({ dismissReason: reason })
          .where(and(eq(suggestions.id, id), eq(suggestions.ownerId, ctx.user.id), isNotNull(suggestions.dismissedAt)))
          .returning({ id: suggestions.id });
  if (!done.length) throw ValidationError.of("__all__", GONE);
}

/** "Rückgängig" / "Zurückholen": open again, the reason cleared. */
export async function restore(ctx: Ctx, input: unknown): Promise<{ notice: string }> {
  const { id } = parse(idInput, input);
  const done =
    id === null
      ? []
      : await ctx.db
          .update(suggestions)
          .set({ dismissedAt: null, dismissReason: "" })
          .where(and(eq(suggestions.id, id), eq(suggestions.ownerId, ctx.user.id)))
          .returning({ id: suggestions.id });
  if (!done.length) throw ValidationError.of("__all__", GONE);
  return { notice: "Wieder zum Auswählen." };
}

/** "Alle zurücksetzen": forgets every dismissed one; later searches may bring them back. */
export async function resetDismissed(ctx: Ctx): Promise<{ notice: string }> {
  await ctx.db.delete(suggestions).where(and(eq(suggestions.ownerId, ctx.user.id), isNotNull(suggestions.dismissedAt)));
  return { notice: "Verworfene zurückgesetzt. Neue Suchen finden sie wieder." };
}

/**
 * The driving estimate for the suggestion the user opened: a current one at once, else
 * "not checked" while the worker makes it (the live update shows it). Any of the user's suggestions, as before.
 */
export async function suggestionCommute(ctx: Ctx, input: unknown): Promise<CommuteAnswer> {
  const { id } = parse(idInput, input);
  const answer = id === null ? null : await requestCommute(ctx, id, enqueueSuggestionCommute);
  if (!answer) throw ValidationError.of("__all__", GONE);
  return answer;
}

/**
 * "Anzeige zusammenfassen": marks the open suggestion pending and queues the glance task,
 * unless a summary exists or a run is already on it. The card shows the run; the live update brings the summary,
 * the failure, or the suggestion's removal when the ad is gone.
 */
export async function requestGlance(ctx: Ctx, input: unknown): Promise<void> {
  const { id } = parse(idInput, input);
  const due = id === null ? null : await markGlancePending(ctx, id);
  if (due === null) throw ValidationError.of("__all__", ALREADY_DONE);
  if (due) await enqueueGlance(id!);
}
