// Passwords and sessions as commands see them. better-auth owns sign-in, sign-up and the session cookie (see
// src/lib/server/auth.ts); these helpers work on its tables directly for what our own commands need: checking the
// current password, setting a new one, and ending sessions. Hashes are made by passwords.ts, the same functions
// better-auth is configured with.
import { and, eq, lt, ne } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { authAccounts, sessions } from "../../db/schema/index.ts";
import { hashPassword, needsRehash, verifyPassword } from "./passwords.ts";

const CREDENTIAL = "credential";

/** The stored hash of the user's password, or null when the account has none. */
export async function passwordHashOf(db: Db, userId: number): Promise<string | null> {
  const [row] = await db
    .select({ password: authAccounts.password })
    .from(authAccounts)
    .where(and(eq(authAccounts.userId, userId), eq(authAccounts.providerId, CREDENTIAL)));
  return row?.password ?? null;
}

/** True when `password` is the user's current password. */
export async function checkPassword(db: Db, userId: number, password: string): Promise<boolean> {
  const stored = await passwordHashOf(db, userId);
  return stored !== null && (await verifyPassword(password, stored));
}

/** Sets the user's password (creating the credential row if missing). Sessions are left alone: see endSessions. */
export async function setPassword(db: Db, userId: number, password: string): Promise<void> {
  const hash = await hashPassword(password);
  await db
    .insert(authAccounts)
    .values({ userId, accountId: String(userId), providerId: CREDENTIAL, password: hash })
    .onConflictDoUpdate({
      target: [authAccounts.providerId, authAccounts.accountId],
      set: { password: hash, updatedAt: new Date() },
    });
}

/** After a successful sign-in: re-hash a PBKDF2 or weaker hash with the current scheme. */
export async function upgradePasswordHash(db: Db, userId: number, password: string): Promise<boolean> {
  const stored = await passwordHashOf(db, userId);
  if (!stored || !needsRehash(stored) || !(await verifyPassword(password, stored))) return false;
  await setPassword(db, userId, password);
  return true;
}

/** Ends the user's sessions; with `except`, the session with that token (the current browser) stays signed in. */
export async function endSessions(db: Db, userId: number, { except }: { except?: string } = {}): Promise<void> {
  await db
    .delete(sessions)
    .where(except ? and(eq(sessions.userId, userId), ne(sessions.token, except)) : eq(sessions.userId, userId));
}

/** Removes expired sessions; runs on a schedule. */
export async function deleteExpiredSessions(db: Db, now = new Date()): Promise<number> {
  const deleted = await db.delete(sessions).where(lt(sessions.expiresAt, now)).returning({ id: sessions.id });
  return deleted.length;
}
