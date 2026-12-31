// Confirming the e-mail address (new; the old app had none), the worker's part: the link's token and its mail
// (recovery.ts opens the link). The token is better-auth's e-mail verification token: a JWT with the address and the
// user id, signed with the app secret (auth.ts gives better-auth the same `env.secretKey`), which better-auth's
// verifyEmail checks. An unconfirmed address blocks nothing: the app shows a notice with "E-Mail erneut senden" until
// it is confirmed. A new account and a changed address get the mail.
import { createEmailVerificationToken } from "better-auth/api";
import { eq } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { getDb } from "../../db/client.ts";
import { users } from "../../db/schema/index.ts";
import { env } from "../../env.ts";
import { defineTask, enqueue } from "../../queue/boss.ts";
import { sendMail } from "../notifications/mail.ts";
import { verifyEmailMail } from "./mails.ts";

/** A confirmation link works for 48 hours, and only while the account still has the address it was sent to. */
export const VERIFY_TOKEN_SECONDS = 48 * 60 * 60;

export const VERIFICATION_QUEUED = "Deine Bestätigungs-E-Mail ist für den Versand vorgemerkt.";
export const VERIFICATION_UNAVAILABLE =
  "Der E-Mail-Versand ist derzeit nicht verfügbar. Bitte versuche es später erneut.";
export const ALREADY_VERIFIED = "Deine E-Mail-Adresse ist schon bestätigt.";

/** The confirmation page. Always on the configured app address, never a request's Host. */
export function verifyUrl(token: string): string {
  return `${env.appSiteUrl}/verify-email/${token}`;
}

/** A confirmation token for the user's address (what the mail links to). */
export function verificationToken(userId: number, email: string): Promise<string> {
  return createEmailVerificationToken(env.secretKey, email, undefined, VERIFY_TOKEN_SECONDS, {
    userId: String(userId),
  });
}

/**
 * Mails a confirmation link to the user's current address, unless it is confirmed already or the account is off.
 * The token is made at sending time, so it never sits in the job's payload.
 */
export const sendVerification = defineTask<{ userId: number }>({
  name: "mail-verify-email",
  async handler({ userId }) {
    const [user] = await getDb()
      .select({ email: users.email, verified: users.emailVerified, isActive: users.isActive })
      .from(users)
      .where(eq(users.id, userId));
    if (!user || user.verified || !user.isActive) return;
    const mail = verifyEmailMail(user.email, verifyUrl(await verificationToken(userId, user.email)));
    if (!(await sendMail(mail))) throw new Error("Verification mail delivery is disabled");
  },
});

/** Queues the confirmation mail (one waiting per user). */
export async function queueVerification(userId: number): Promise<void> {
  await enqueue(sendVerification, { userId }, { key: `verify-email:${userId}` });
}

/** "E-Mail erneut senden": queues the mail unless the address is confirmed; returns the notice to show. */
export async function resendVerification(ctx: Ctx): Promise<string> {
  const [row] = await ctx.db.select({ verified: users.emailVerified }).from(users).where(eq(users.id, ctx.user.id));
  if (row?.verified) return ALREADY_VERIFIED;
  if (!env.mailReady && !env.e2eMailOutbox) return VERIFICATION_UNAVAILABLE;
  await queueVerification(ctx.user.id);
  return VERIFICATION_QUEUED;
}
