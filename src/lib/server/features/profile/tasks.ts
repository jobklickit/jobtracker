// The profile's AI operations as keyed tasks (brief rule 8): "Bereiche vorschlagen"
// and "Daraus lernen". The click marks the run pending (commands.ts); the task asks
// the AI outside any transaction, then stores the result and the run's end (its notice, or the user-readable reason
// it failed: "no AI" included, since a click must end visibly) and tells the open profile pages. No retries: the
// user clicks again.
import { describeAiError } from "../../ai/errors.ts";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { getDb } from "../../db/client.ts";
import { profiles, suggestions, users } from "../../db/schema/index.ts";
import { NoAiError } from "../../ai/client.ts";
import { defineTask, enqueue } from "../../queue/boss.ts";
import { learnExclusions, suggestFields } from "./ai.ts";
import { profileEntries, profileRow, savedJobTitles } from "./queries.ts";
import { profileChanged, withProfile } from "./row.ts";
import {
  acceptLearned,
  DISMISSED_FOR_AI,
  dismissedTerms,
  interestSuggestions,
  keepSuggestions,
  learnedNotice,
  learnedState,
  LEARN_NEEDS_MORE,
  MIN_DISMISSED,
} from "./rules.ts";

export const AI_FAILED = "Die KI-Anfrage ist fehlgeschlagen. Bitte versuche es erneut.";
/** The notice after "Bereiche vorschlagen" (the old endpoint's default). */
export const DISCOVERED = "Gespeichert";

async function userCtx(userId: number): Promise<Ctx | null> {
  const db = getDb();
  const [user] = await db
    .select({ id: users.id, email: users.email, firstName: users.firstName, isStaff: users.isStaff })
    .from(users)
    .where(eq(users.id, userId));
  return user ? { db, user } : null;
}

const ended = (holder: unknown, status: "done" | "failed", message: string) => {
  const base = holder && typeof holder === "object" ? (holder as Record<string, unknown>) : {};
  const run = (base.run && typeof base.run === "object" ? base.run : {}) as Record<string, unknown>;
  return { ...base, run: { ...run, status, message } };
};

function failure(error: unknown): string {
  if (error instanceof NoAiError) return error.message;
  console.error("profile AI task failed", describeAiError(error));
  return AI_FAILED;
}

/** "Bereiche vorschlagen": new AI suggestions go first; shown and dismissed ones are skipped. */
export async function discover(userId: number): Promise<void> {
  const ctx = await userCtx(userId);
  if (!ctx) return;
  const profile = await profileRow(ctx.db, userId);
  let found: unknown[] = [];
  let error = "";
  try {
    const titles = await savedJobTitles(ctx.db, userId);
    const material = {
      ...(await profileEntries(ctx.db, userId)),
      ...(profile.wantedJobTypes.length ? { "wanted-job-types": profile.wantedJobTypes.join(", ") } : {}),
      "saved-jobs": titles.join("; "),
    };
    const skip = [
      ...interestSuggestions(profile.interestMap, profile).map((s) => s.term),
      ...dismissedTerms(profile.interestMap),
    ];
    found = await suggestFields(ctx, { interests: profile.wantedFields, material, skip });
  } catch (caught) {
    error = failure(caught);
  }
  await withProfile(ctx.db, userId, async (tx, current) => {
    const map = error ? current.interestMap : keepSuggestions(current.interestMap, found, current);
    await tx
      .update(profiles)
      .set({ interestMap: ended(map, error ? "failed" : "done", error || DISCOVERED) as never })
      .where(eq(profiles.id, current.id));
  });
}

/** "Daraus lernen": the newest 60 dismissed suggestions → title words that join the exclusions. */
export async function learn(userId: number): Promise<void> {
  const ctx = await userCtx(userId);
  if (!ctx) return;
  const profile = await profileRow(ctx.db, userId);
  const rows = await ctx.db
    .select({ title: suggestions.title, company: suggestions.company, reason: suggestions.dismissReason })
    .from(suggestions)
    .where(and(eq(suggestions.ownerId, userId), isNotNull(suggestions.dismissedAt)))
    .orderBy(desc(suggestions.dismissedAt), desc(suggestions.id))
    .limit(DISMISSED_FOR_AI);
  const wanted = [...profile.wantedJobTypes, ...profile.wantedFields];
  let found: unknown[] = [];
  let error = "";
  if (rows.length < MIN_DISMISSED) error = LEARN_NEEDS_MORE;
  else
    try {
      const dismissed = rows.map((s) => `- ${s.title} (${s.company})` + (s.reason ? `: ${s.reason}` : "")).join("\n");
      found = await learnExclusions(ctx, {
        dismissed,
        excluded: profile.excludedKeywords,
        wanted,
        skip: learnedState(profile.learnedExclusions).rejected,
      });
    } catch (caught) {
      error = failure(caught);
    }
  await withProfile(ctx.db, userId, async (tx, current) => {
    if (error) {
      await tx
        .update(profiles)
        .set({ learnedExclusions: ended(current.learnedExclusions, "failed", error) as never })
        .where(eq(profiles.id, current.id));
      return;
    }
    const next = acceptLearned(
      current.learnedExclusions,
      found,
      { excludedKeywords: current.excludedKeywords, wanted: [...current.wantedJobTypes, ...current.wantedFields] },
      rows.length,
    );
    await tx
      .update(profiles)
      .set({
        excludedKeywords: next.excludedKeywords,
        learnedExclusions: ended(
          { ...(current.learnedExclusions as object), ...next.learned },
          "done",
          learnedNotice(next.added),
        ) as never,
      })
      .where(eq(profiles.id, current.id));
  });
  if (!error) await profileChanged(ctx);
}

export const discoverTask = defineTask<{ userId: number }>({
  name: "profile-discover",
  retryLimit: 0,
  handler: ({ userId }) => discover(userId),
});

export const learnTask = defineTask<{ userId: number }>({
  name: "profile-learn",
  retryLimit: 0,
  handler: ({ userId }) => learn(userId),
});

export function enqueueDiscover(userId: number) {
  return enqueue(discoverTask, { userId }, { key: `profile-discover:${userId}` });
}

export function enqueueLearn(userId: number) {
  return enqueue(learnTask, { userId }, { key: `profile-learn:${userId}` });
}
