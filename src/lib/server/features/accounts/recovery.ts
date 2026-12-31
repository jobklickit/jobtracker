// "Passwort vergessen?" and the address confirmation link (new; the old app had neither), the pages' part. The worker
// makes the tokens and sends the mails (reset-tokens.ts, verification.ts); better-auth checks and spends them here.
//
// No account enumeration: a reset request only validates the address and queues a task, so the answer and its timing
// are the same whether or not an account exists.
import { createHash } from "node:crypto";
import { APIError } from "better-auth/api";
import { and, eq, gt } from "drizzle-orm";
import { forgotPasswordSchema, resetPasswordSchema } from "../../../schemas/auth.ts";
import { getAuth } from "../../auth.ts";
import type { Db } from "../../db/client.ts";
import { users, verifications } from "../../db/schema/index.ts";
import { parse, ValidationError } from "../../errors.ts";
import { enqueue } from "../../queue/boss.ts";
import { passwordProblems } from "./passwords.ts";
import { forgetResetTokens, hashResetIdentifier, RESET_PREFIX, sendPasswordReset } from "./reset-tokens.ts";
import { PASSWORD_MISMATCH } from "./settings.ts";

/** The one answer to a reset request, whether or not the address has an account. */
export const RESET_SENT = "Wenn es ein Konto mit dieser Adresse gibt, haben wir dir eine E-Mail geschickt.";
export const RESET_LINK_INVALID = "Dieser Link ist ungültig oder abgelaufen. Fordere einfach einen neuen an.";
/** On the login page after a reset. */
export const RESET_DONE = "Dein Passwort ist geändert. Melde dich jetzt mit dem neuen Passwort an.";

// Tokens are 24 URL-safe characters (reset-tokens.ts); anything far off is refused before a query.
const TOKEN_SHAPE = /^[\w-]{16,64}$/;

/** "Link senden": validates the address and queues the mail. Returns the one answer for every address. */
export async function requestPasswordReset(input: unknown): Promise<string> {
  const values = parse(forgotPasswordSchema, input);
  // One waiting request per address (a double click sends one mail); the key holds no address.
  const key = createHash("sha256").update(values.email).digest("base64url").slice(0, 32);
  await enqueue(sendPasswordReset, { email: values.email }, { key: `password-reset:${key}` });
  return RESET_SENT;
}

/** The active account a reset link belongs to, or null when the link is unknown, used, expired or the account off. */
export async function resetTarget(db: Db, token: string) {
  if (!TOKEN_SHAPE.test(token)) return null;
  const identifier = await hashResetIdentifier(RESET_PREFIX + token);
  const [row] = await db
    .select({ userId: verifications.value })
    .from(verifications)
    .where(and(eq(verifications.identifier, identifier), gt(verifications.expiresAt, new Date())))
    .limit(1);
  const userId = Number(row?.userId);
  if (!Number.isInteger(userId)) return null;
  const [user] = await db
    .select({ id: users.id, email: users.email, firstName: users.firstName, lastName: users.lastName })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.isActive, true)));
  return user ?? null;
}

/**
 * "Passwort speichern" on the reset page: the new password twice, with the rules of registration and settings. On
 * success better-auth spends the token, sets the password and ends every session of the user, in one transaction;
 * the user's other open reset links stop working too. API and MCP tokens stay valid, as after a password change
 * (on purpose). Returns the user id.
 */
export async function resetPassword(db: Db, token: string, input: unknown): Promise<number> {
  const user = await resetTarget(db, token);
  if (!user) throw ValidationError.of("__all__", RESET_LINK_INVALID);
  const values = parse(resetPasswordSchema, input);
  if (values.new_password1 !== values.new_password2) throw ValidationError.of("new_password2", PASSWORD_MISMATCH);
  const problems = passwordProblems(values.new_password2, user);
  if (problems.length) throw new ValidationError({ new_password2: problems });
  try {
    await getAuth().api.resetPassword({ body: { token, newPassword: values.new_password1 } });
  } catch (err) {
    // Spent or expired between the check above and now (a second tab, the hour just ended).
    if (err instanceof APIError) throw ValidationError.of("__all__", RESET_LINK_INVALID);
    throw err;
  }
  await forgetResetTokens(db, user.id);
  return user.id;
}

/**
 * Opens a confirmation link: true when the address is confirmed now (or was already). False for a forged or expired
 * link, or an outdated one (the account's address changed since; the token names the old one). Opening it again
 * changes nothing.
 */
export async function verifyEmail(token: string): Promise<boolean> {
  if (!token || token.length > 2048) return false;
  try {
    await getAuth().api.verifyEmail({ query: { token } });
    return true;
  } catch (err) {
    if (err instanceof APIError) return false;
    throw err;
  }
}
