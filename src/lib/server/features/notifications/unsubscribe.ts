// One-click unsubscribe from the weekly review and the daily digest, without a
// login: whoever gets the mail can stop it, also when someone else entered the address. The token is the
// signed profile id (signing.ts) with one salt per mail, no expiry, so links in mails already sent keep
// working; it only ever switches off the one setting of the profile it was made for.
import { eq } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { profiles } from "../../db/schema/index.ts";
import { env } from "../../env.ts";
import { dumps, loads } from "./signing.ts";

export type Unsubscribable = "weekly" | "daily";

/** Per mail: the path, the signing salt, the profile switch and what the answer says it no longer sends. */
const KINDS = {
  weekly: {
    path: "/wochenrueckblick/abbestellen/",
    salt: "profiles.weekly_unsubscribe",
    column: "weeklyEmail",
    what: "keinen Wochenrückblick",
  },
  daily: {
    path: "/zusammenfassung/abbestellen/",
    salt: "profiles.daily_unsubscribe",
    column: "dailyEmail",
    what: "keine tägliche Zusammenfassung",
  },
} as const;

export const INVALID_LINK = "Der Link ist ungültig.";

/** The absolute unsubscribe link for a profile, as the mails carry it. */
export function unsubscribeUrl(profileId: number, kind: Unsubscribable, now = new Date()): string {
  const { path, salt } = KINDS[kind];
  return `${env.appSiteUrl}${path}${dumps(profileId, salt, now)}`;
}

/** The profile id a token was signed for, or null for a forged, foreign-salted or malformed one. */
export function readUnsubscribeToken(token: string, kind: Unsubscribable): number | null {
  const value = loads(token, KINDS[kind].salt);
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * Switches the mail off for the token's profile. Returns the plain-text answer and its status: 200 "Abbestellt. …"
 * (also when the profile is gone meanwhile), 400 for an invalid link. `dryRun` checks the token only (HEAD).
 */
export async function unsubscribe(
  db: Db,
  kind: Unsubscribable,
  token: string,
  { dryRun = false } = {},
): Promise<{ status: 200 | 400; text: string }> {
  const profileId = readUnsubscribeToken(token, kind);
  if (profileId === null) return { status: 400, text: INVALID_LINK };
  const { column, what } = KINDS[kind];
  if (!dryRun)
    await db
      .update(profiles)
      .set({ [column]: false })
      .where(eq(profiles.id, profileId));
  return { status: 200, text: `Abbestellt. Du bekommst ${what} mehr.` };
}
