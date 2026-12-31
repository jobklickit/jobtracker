// The profile row every write starts from: created on the first write (as the old Profile.for_user did), locked for
// the rest of the transaction, and the live update to the user's open profile pages sent with the commit.
import type { Ctx } from "../../context.ts";
import { profiles } from "../../db/schema/index.ts";
import type { Tx } from "../../idempotency.ts";
import { notify } from "../../live/notify.ts";
import { profileChanged as analysisProfileChanged } from "../analysis/fit.ts";
import { eq } from "drizzle-orm";

export type ProfileRow = typeof profiles.$inferSelect;

/** The user's profile row, created if missing, locked for the rest of the transaction. */
export async function lockProfile(tx: Tx, userId: number): Promise<ProfileRow> {
  await tx.insert(profiles).values({ userId }).onConflictDoNothing({ target: profiles.userId });
  const [row] = await tx.select().from(profiles).where(eq(profiles.userId, userId)).for("update");
  return row!;
}

/** Locks the profile, runs `change`, and tells the user's open pages (topic `profile`) once it commits. */
export async function withProfile<T>(
  db: Ctx["db"],
  userId: number,
  change: (tx: Tx, profile: ProfileRow) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    const profile = await lockProfile(tx, userId);
    const result = await change(tx, profile);
    await notify(tx, { userId, topic: "profile" });
    return result;
  });
}

/**
 * The profile's material (skills, entries, CV: what a fit is built from) or its wishes changed; call after commit.
 * The analysis feature refreshes the list's Passung and re-checks the fresh jobs (features/analysis/fit.ts).
 */
export async function profileChanged(
  ctx: Ctx,
  // What changed; the analysis re-checks both for now (onboarding passes it).
  _what?: { material?: boolean; wishes?: boolean },
): Promise<void> {
  await analysisProfileChanged(ctx.user.id);
}
