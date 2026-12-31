// Password reset links, the worker's part (recovery.ts has the pages' part). A token is stored the way better-auth
// reads it (`verifications`, identifier "reset-password:<token>", value = user id; src/lib/server/auth.ts hashes the
// token part, see hashResetIdentifier), so better-auth's resetPassword checks and spends it: single use, one hour.
//
// The token is made here, in the task, rather than by better-auth's requestPasswordReset: the worker cannot load
// auth.ts (it needs SvelteKit's request store), and the request itself must not look the address up (same answer,
// same timing for every address). The mail is sent in the same task, so the token never sits in a job's payload, and
// a failed delivery is retried like every other mail.
import { createHash, randomBytes } from "node:crypto";
import { and, eq, like, sql } from "drizzle-orm";
import { getDb, type Db } from "../../db/client.ts";
import { users, verifications } from "../../db/schema/index.ts";
import { env } from "../../env.ts";
import { defineTask } from "../../queue/boss.ts";
import { sendMail } from "../notifications/mail.ts";
import { passwordResetMail } from "./mails.ts";

/** better-auth's identifier of a reset token: this prefix, then the token. */
export const RESET_PREFIX = "reset-password:";

/** A reset link works for one hour. */
export const RESET_TOKEN_SECONDS = 60 * 60;

/**
 * The stored identifier (better-auth's `verification.storeIdentifier` for the prefix, auth.ts): the prefix stays
 * readable, so forgetResetTokens finds a user's open tokens; the token itself only as its SHA-256, so the table never
 * holds a usable link.
 */
export async function hashResetIdentifier(identifier: string): Promise<string> {
  const token = identifier.startsWith(RESET_PREFIX) ? identifier.slice(RESET_PREFIX.length) : identifier;
  return RESET_PREFIX + createHash("sha256").update(token).digest("base64url");
}

/** The page that sets the new password. Always on the configured app address, never a request's Host. */
export function resetUrl(token: string): string {
  return `${env.appSiteUrl}/reset-password/${token}`;
}

/** Stores a new reset token for the user (144 random bits, 24 URL-safe characters) and returns it. */
export async function issueResetToken(db: Db, userId: number, now = new Date()): Promise<string> {
  const token = randomBytes(18).toString("base64url");
  await db.insert(verifications).values({
    identifier: await hashResetIdentifier(RESET_PREFIX + token),
    value: String(userId),
    expiresAt: new Date(now.getTime() + RESET_TOKEN_SECONDS * 1000),
  });
  return token;
}

/** Every open reset link of the user stops working (after a reset, or when the address changes). */
export async function forgetResetTokens(db: Db, userId: number): Promise<void> {
  await db
    .delete(verifications)
    .where(and(like(verifications.identifier, `${RESET_PREFIX}%`), eq(verifications.value, String(userId))));
}

/**
 * Mails a reset link to the active account with this address; for an unknown or deactivated one nothing happens. The
 * payload holds the address, so finished jobs go after a minute. Each retry mails a fresh link.
 */
export const sendPasswordReset = defineTask<{ email: string }>({
  name: "mail-password-reset",
  deleteAfterSeconds: 60,
  async handler({ email }) {
    const db = getDb();
    const [user] = await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(and(sql`lower(${users.email}) = ${email.toLowerCase()}`, eq(users.isActive, true)));
    if (!user) return;
    const token = await issueResetToken(db, user.id);
    await sendMail(passwordResetMail(user.email, resetUrl(token)));
  },
});
