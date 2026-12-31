// "Auf einen Blick" for a suggestion:
// only on the user's click, the worker fetches the ad and asks the AI for its digest. The click (commands.ts
// requestGlance) marks the row pending and enqueues the task `finder-glance`, keyed per suggestion (tasks.ts); the
// web process never fetches an ad or calls a model in a request. The run (`runGlance`), as the old flow:
//   1. the suggestion must still be open (taken or dismissed meanwhile: nothing happens),
//   2. fetch `suggestion.url` with the intake preview's protections; 404/410 → `removeGone` (the page, which saw the
//      suggestion pending and then gone, says GONE_NOTICE); another fetch error →
//      `Die Anzeige ließ sich nicht laden: <reason>`,
//   3. `adText(text)`; empty → NO_TEXT; `keepAdText` (kept even without AI: the skill check then reads the ad),
//   4. the `digest` AI with title, company and the text (NoAiError → its message, or "Gerade ist keine KI
//      verfügbar."), then `saveGlance` (passages not in the ad dropped, at most 6),
//   5. `notify(tx, {userId, topic: "suggestions"})` so the open page shows it.
// A failure is stored on the row as `{error}` and shown on the card, so a click always ends visibly.
import { describeAiError } from "../../ai/errors.ts";
import { and, eq, isNull } from "drizzle-orm";
import { digest } from "../../ai/tasks/digest.ts";
import { NoAiError } from "../../ai/client.ts";
import type { Ctx } from "../../context.ts";
import type { Db } from "../../db/client.ts";
import { getDb } from "../../db/client.ts";
import { suggestions, users } from "../../db/schema/index.ts";
import { notify } from "../../live/notify.ts";
import { grounded } from "../analysis/highlight.ts";
import { FetchError, fetchPage, ListingUnavailable } from "../jobs/fetching.ts";
import { fetchSettings } from "../jobs/tasks.ts";

/** The ad text kept for the skill check and the digest (characters). */
export const GLANCE_TEXT = 20_000;
export const GLANCE_POINTS = 6;
export const NO_TEXT = "Die Anzeige hat keinen lesbaren Text.";
export { GLANCE_GONE as GONE_NOTICE } from "../../../copy/finder.ts";
export const GLANCE_FAILED = "Das hat gerade nicht geklappt. Bitte versuche es erneut.";
export const NO_AI_NOW = "Gerade ist keine KI verfügbar.";
/** A pending glance older than this counts as failed (a worker died with it): the button shows again. */
export const GLANCE_PENDING_MS = 10 * 60 * 1000;

export const notLoaded = (reason: string) => `Die Anzeige ließ sich nicht laden: ${reason}`;

/** The user's open suggestion `id`, or null (taken, dismissed or someone else's). */
export async function openSuggestion(ctx: Ctx, id: number) {
  const [row] = await ctx.db
    .select()
    .from(suggestions)
    .where(and(eq(suggestions.id, id), eq(suggestions.ownerId, ctx.user.id), isNull(suggestions.dismissedAt)));
  return row ?? null;
}

/** A fetched ad's text as kept: whitespace collapsed, cut to GLANCE_TEXT. */
export const adText = (text: string) => text.split(/\s+/).filter(Boolean).join(" ").slice(0, GLANCE_TEXT);

export async function keepAdText(db: Db, id: number, text: string): Promise<void> {
  await db.update(suggestions).set({ adText: text }).where(eq(suggestions.id, id));
}

/** The digest as the card shows it: its role, and only the passages that occur in the ad. */
export async function saveGlance(
  db: Db,
  id: number,
  raw: { role?: unknown; key_passages?: unknown },
  text: string,
): Promise<{ role: string; points: string[] }> {
  const passages = Array.isArray(raw.key_passages) ? raw.key_passages.map((p) => String(p).trim()) : [];
  const glance = {
    role: String(raw.role ?? "").trim(),
    points: passages.filter((p) => grounded(p, text)).slice(0, GLANCE_POINTS),
  };
  await db.update(suggestions).set({ glance }).where(eq(suggestions.id, id));
  return glance;
}

/**
 * The ad is gone (404/410): deleted, not dismissed (that would feed the AI's not-wanted list); a later search may
 * bring it back while the job database still lists it.
 */
export async function removeGone(db: Db, userId: number, id: number): Promise<void> {
  await db.delete(suggestions).where(and(eq(suggestions.id, id), eq(suggestions.ownerId, userId)));
}

/** The run failed: the card shows `message` and offers the button again. */
export async function failGlance(db: Db, id: number, message: string): Promise<void> {
  await db
    .update(suggestions)
    .set({ glance: { error: message } })
    .where(eq(suggestions.id, id));
}

/** The glance as stored: ready (`role`/`points` written), pending (asked less than 10 minutes ago) or failed. */
export function glanceState(
  value: { role?: unknown; points?: unknown; requestedAt?: unknown; error?: unknown } | null | undefined,
  now = Date.now(),
): { glance: { role: string; points: string[] } | null; pending: boolean; error: string } {
  if (value && ("role" in value || "points" in value))
    return {
      glance: {
        role: String(value.role ?? ""),
        points: Array.isArray(value.points) ? value.points.map(String) : [],
      },
      pending: false,
      error: "",
    };
  const asked = typeof value?.requestedAt === "string" ? Date.parse(value.requestedAt) : Number.NaN;
  return {
    glance: null,
    pending: Number.isFinite(asked) && now - asked < GLANCE_PENDING_MS,
    error: typeof value?.error === "string" ? value.error : "",
  };
}

/**
 * The click: the user's open suggestion is marked pending (a stored error goes). Returns whether the task must run:
 * not when a summary exists or a run is already on it. Null when the suggestion is not open (taken, dismissed,
 * someone else's).
 */
export async function markGlancePending(ctx: Ctx, id: number, now = new Date()): Promise<boolean | null> {
  return ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .select({ glance: suggestions.glance })
      .from(suggestions)
      .where(and(eq(suggestions.id, id), eq(suggestions.ownerId, ctx.user.id), isNull(suggestions.dismissedAt)))
      .for("update");
    if (!row) return null;
    const state = glanceState(row.glance, now.getTime());
    if (state.glance || state.pending) return false;
    await tx
      .update(suggestions)
      .set({ glance: { requestedAt: now.toISOString() } })
      .where(eq(suggestions.id, id));
    return true;
  });
}

export type GlanceOutcome = "ready" | "failed" | "gone" | "skipped";

/** The task's run for one suggestion (see the module comment). Never throws for a failed fetch or AI call. */
export async function runGlance(id: number): Promise<GlanceOutcome> {
  const db = getDb();
  const [row] = await db
    .select({
      suggestion: suggestions,
      user: { id: users.id, email: users.email, firstName: users.firstName, isStaff: users.isStaff },
    })
    .from(suggestions)
    .innerJoin(users, eq(users.id, suggestions.ownerId))
    .where(and(eq(suggestions.id, id), isNull(suggestions.dismissedAt)));
  if (!row) return "skipped";
  const { suggestion, user } = row;
  const ctx: Ctx = { db, user };
  const told = () => notify(db, { userId: user.id, topic: "suggestions" });
  const fail = async (message: string): Promise<GlanceOutcome> => {
    await failGlance(db, id, message);
    await told();
    return "failed";
  };

  let page;
  try {
    page = await fetchPage(suggestion.url, fetchSettings.options);
  } catch (error) {
    if (error instanceof ListingUnavailable) {
      await removeGone(db, user.id, id);
      await told();
      return "gone";
    }
    if (error instanceof FetchError) return fail(notLoaded(error.message));
    console.warn(`Suggestion glance ${id} failed`, describeAiError(error));
    return fail(GLANCE_FAILED);
  }
  const text = adText(page.text);
  if (!text) return fail(NO_TEXT);
  await keepAdText(db, id, text);

  let raw;
  try {
    raw = (
      await digest(ctx, {
        jobId: null,
        title: suggestion.title,
        company: suggestion.company,
        text,
        automatic: false,
      })
    ).output;
  } catch (error) {
    if (error instanceof NoAiError) return fail(error.message || NO_AI_NOW);
    console.warn(`Suggestion glance ${id} failed`, describeAiError(error));
    return fail(GLANCE_FAILED);
  }
  await saveGlance(db, id, raw, text);
  await told();
  return "ready";
}
