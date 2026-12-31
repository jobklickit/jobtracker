// Getting an account: only through a user's invitation link (/invite/<key>). Who invited a browser is remembered in
// its signed grants cookie (http/grants.ts); these functions take and return grants, the routes read and write the
// cookie.
import { and, eq, sql } from "drizzle-orm";
import { registerSchema } from "../../../schemas/auth.ts";
import type { Db } from "../../db/client.ts";
import { authAccounts, profiles, users } from "../../db/schema/index.ts";
import { parse, ValidationError, type FieldErrors } from "../../errors.ts";
import type { Grants } from "../../http/grants.ts";
import { enqueue } from "../../queue/boss.ts";
import { sendWelcome } from "./mails.ts";
import { hashPassword, passwordProblems } from "./passwords.ts";
import { queueVerification } from "./verification.ts";

export const INVITATION_NEEDED = "Ein Konto kannst du nur mit einem Einladungslink anlegen.";
export const INVITATION_GONE = "Dieser Einladungslink gilt nicht mehr. Frag nach einem neuen Link.";

/** E-mail addresses are unique case-insensitively (the index enforces it; this gives the friendly message). */
async function emailTaken(db: Db, email: string): Promise<boolean> {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.email}) = ${email}`)
    .limit(1);
  return Boolean(row);
}

/** Who invited this browser, checked against the database: the message to refuse with, or the inviter's id. */
export async function invitedBy(db: Db, grants: Grants): Promise<{ refused: string } | { inviterId: number }> {
  if (!grants.inviter) return { refused: INVITATION_NEEDED };
  const inviter = await inviterForKey(db, grants.inviter.key);
  // Renewed meanwhile, or the inviter's account is gone or deactivated.
  return inviter?.id === grants.inviter.id ? { inviterId: inviter.id } : { refused: INVITATION_GONE };
}

/**
 * Creates the account (user, password and profile in one transaction), then queues the welcome mail. Returns the new
 * user id; the route signs the user in.
 */
export async function register(db: Db, inviterId: number, input: unknown): Promise<number> {
  const values = parse(registerSchema, input);
  const errors: FieldErrors = {};
  if (await emailTaken(db, values.email)) errors.email = ["Mit dieser E-Mail gibt es schon ein Konto. Melde dich an."];
  if (values.password1 !== values.password2) errors.password2 = ["Die Passwörter stimmen nicht überein."];
  else if (!errors.email) {
    const problems = passwordProblems(values.password1, { email: values.email });
    if (problems.length) errors.password1 = problems;
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);

  const hash = await hashPassword(values.password1);
  const userId = await db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({ email: values.email, invitedById: inviterId })
      .returning({ id: users.id });
    if (!user) throw new Error("user not created");
    await tx
      .insert(authAccounts)
      .values({ userId: user.id, accountId: String(user.id), providerId: "credential", password: hash });
    await tx.insert(profiles).values({ userId: user.id, onboardingStep: 1 });
    return user.id;
  });
  await enqueue(sendWelcome, { userId }, { key: `welcome:${userId}` });
  await queueVerification(userId);
  return userId;
}

/** /invite/<key>: the active user whose invitation link this is, or null. */
export async function inviterForKey(db: Db, key: string): Promise<NonNullable<Grants["inviter"]> | null> {
  if (!key || key.length > 32) return null;
  const [inviter] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.inviteKey, key), eq(users.isActive, true)));
  return inviter ? { id: inviter.id, key } : null;
}
