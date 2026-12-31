// The settings page: what it shows, and the
// account writes behind it. Every query is scoped to the signed-in user. Credential values never leave the server.
import { randomBytes, randomUUID } from "node:crypto";
import { and, count, eq, ne, sql } from "drizzle-orm";
import type { z } from "zod";
import type { Ctx } from "../../context.ts";
import { profiles, users } from "../../db/schema/index.ts";
import { env } from "../../env.ts";
import { ValidationError, type FieldErrors } from "../../errors.ts";
import { accountDelete, automation, emailChange, notifications, passwordChange } from "../../../schemas/settings.ts";
import { feedToken } from "../planner/feed.ts";
import { removeUpload } from "./inactivity.ts";
import { checkPassword, endSessions, setPassword } from "./credentials.ts";
import { passwordProblems } from "./passwords.ts";
import { forgetResetTokens } from "./reset-tokens.ts";
import { ensureInviteKey } from "./shell.ts";
import { listTokens, type TokenRow } from "./tokens.ts";
import { queueVerification } from "./verification.ts";

export const WRONG_PASSWORD = "Das Passwort stimmt nicht.";
export const WRONG_OLD_PASSWORD = "Das alte Passwort war falsch. Bitte neu eingeben.";
export const PASSWORD_MISMATCH = "Die beiden Passwörter sind nicht identisch.";
export const EMAIL_TAKEN = "Diese E-Mail gehört schon zu einem anderen Konto.";

export interface Preferences {
  aiParsing: boolean;
  aiMatching: boolean;
  detailedSteps: boolean;
  followUpDays: number;
  weeklyEmail: boolean;
  dailyEmail: boolean;
}

export interface SettingsPage {
  /** The login address ("Angemeldet als"). */
  email: string;
  inviteKey: string;
  /** How many accounts registered through the user's share link. */
  invitees: number;
  /** The signed part of the calendar feed link. */
  feedToken: string;
  preferences: Preferences;
  /** The mail switches are offered only where mail can go out. */
  mailReady: boolean;
  tokens: TokenRow[];
}

const PREFERENCE_COLUMNS = {
  aiParsing: profiles.aiParsing,
  aiMatching: profiles.aiMatching,
  detailedSteps: profiles.detailedSteps,
  followUpDays: profiles.followUpDays,
  weeklyEmail: profiles.weeklyEmail,
  dailyEmail: profiles.dailyEmail,
};

/** A user without a profile row has the column defaults (the old Profile.for_user created one on first use). */
const DEFAULT_PREFERENCES: Preferences = {
  aiParsing: true,
  aiMatching: true,
  detailedSteps: true,
  followUpDays: 14,
  weeklyEmail: false,
  dailyEmail: false,
};

async function account(ctx: Ctx) {
  const [row] = await ctx.db
    .select({
      email: users.email,
      firstName: users.firstName,
      lastName: users.lastName,
      feedVersion: users.calendarFeedVersion,
    })
    .from(users)
    .where(eq(users.id, ctx.user.id));
  if (!row) throw new Error("signed-in user is missing");
  return row;
}

export async function settingsPage(ctx: Ctx): Promise<SettingsPage> {
  const [user, inviteKey, [invited], [preferences], tokens] = await Promise.all([
    account(ctx),
    ensureInviteKey(ctx),
    ctx.db.select({ n: count() }).from(users).where(eq(users.invitedById, ctx.user.id)),
    ctx.db.select(PREFERENCE_COLUMNS).from(profiles).where(eq(profiles.userId, ctx.user.id)),
    listTokens(ctx),
  ]);
  return {
    email: user.email,
    inviteKey,
    invitees: invited?.n ?? 0,
    feedToken: feedToken(ctx.user.id, user.feedVersion),
    preferences: preferences ?? DEFAULT_PREFERENCES,
    mailReady: env.mailReady,
    tokens,
  };
}

/**
 * Validates each field of `schema` on its own: every field reports its messages, and the valid
 * ones are returned so the cross-field checks can still run.
 */
function fieldwise<S extends z.ZodObject>(schema: S, input: unknown) {
  const source = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const values: Partial<z.output<S>> = {};
  const errors: FieldErrors = {};
  for (const [name, field] of Object.entries(schema.shape) as [keyof z.output<S> & string, z.ZodType][]) {
    const result = field.safeParse(source[name]);
    if (result.success) values[name] = result.data as z.output<S>[typeof name];
    else errors[name] = result.error.issues.map((issue) => issue.message);
  }
  return { values, errors };
}

function add(errors: FieldErrors, field: string, ...messages: string[]) {
  if (messages.length) (errors[field] ??= []).push(...messages);
}

/** Postgres 23505, also when Drizzle wraps the driver's error as its `cause`. */
function isUniqueViolation(error: unknown): boolean {
  for (let current = error; current && typeof current === "object"; current = (current as { cause?: unknown }).cause)
    if ((current as { code?: unknown }).code === "23505") return true;
  return false;
}

function fail(errors: FieldErrors) {
  if (Object.keys(errors).length) throw new ValidationError(errors);
}

/**
 * "E-Mail ändern". Needs the current password; the address must not belong to another account (case-insensitive;
 * the unique index on `lower(email)` decides a race the same way). A new address is unconfirmed until its link is
 * opened (the mail is queued here), and reset links mailed to the old one stop working. Returns true when the
 * address changed.
 */
export async function changeEmail(ctx: Ctx, input: unknown): Promise<boolean> {
  const { values, errors } = fieldwise(emailChange, input);
  if (values.email) {
    const [taken] = await ctx.db
      .select({ id: users.id })
      .from(users)
      .where(and(ne(users.id, ctx.user.id), sql`lower(${users.email}) = ${values.email}`))
      .limit(1);
    if (taken) add(errors, "email", EMAIL_TAKEN);
  }
  if (values.password !== undefined && !(await checkPassword(ctx.db, ctx.user.id, values.password)))
    add(errors, "password", WRONG_PASSWORD);
  fail(errors);
  const { email: current } = await account(ctx);
  if (current === values.email) return false;
  try {
    await ctx.db.update(users).set({ email: values.email!, emailVerified: false }).where(eq(users.id, ctx.user.id));
  } catch (error) {
    if (isUniqueViolation(error)) throw ValidationError.of("email", EMAIL_TAKEN);
    throw error;
  }
  await forgetResetTokens(ctx.db, ctx.user.id);
  await queueVerification(ctx.user.id);
  return true;
}

/**
 * "Passwort ändern": the old password, the new one twice, the password rules checked against the user's name and
 * addresses. Also renews the calendar feed link, as the old app did. The user's other sessions end;
 * `keepSession` is the current browser's session token, which stays signed in (without it, none is ended).
 */
export async function changePassword(
  ctx: Ctx,
  input: unknown,
  { keepSession }: { keepSession?: string } = {},
): Promise<void> {
  const { values, errors } = fieldwise(passwordChange, input);
  const user = await account(ctx);
  if (values.old_password !== undefined && !(await checkPassword(ctx.db, ctx.user.id, values.old_password)))
    add(errors, "old_password", WRONG_OLD_PASSWORD);
  const { new_password1: first, new_password2: second } = values;
  if (first && second && first !== second) add(errors, "new_password2", PASSWORD_MISMATCH);
  else if (second)
    add(
      errors,
      "new_password2",
      ...passwordProblems(second, {
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
      }),
    );
  fail(errors);
  await ctx.db.transaction(async (tx) => {
    await setPassword(tx as unknown as Ctx["db"], ctx.user.id, first!);
    await tx.update(users).set({ calendarFeedVersion: randomUUID() }).where(eq(users.id, ctx.user.id));
    // The other sessions end here.
    if (keepSession) await endSessions(tx as unknown as Ctx["db"], ctx.user.id, { except: keepSession });
  });
}

/**
 * "Konto löschen": confirmed with the password. Deletes the user and, through the foreign keys, everything they own
 * (sessions and tokens included), then their CV file from the uploads volume.
 */
export async function deleteAccount(ctx: Ctx, input: unknown): Promise<void> {
  const { values, errors } = fieldwise(accountDelete, input);
  if (values.password !== undefined && !(await checkPassword(ctx.db, ctx.user.id, values.password)))
    add(errors, "password", WRONG_PASSWORD);
  fail(errors);
  // One statement: the select sees the profile the delete cascades to.
  const { rows } = await ctx.db.execute<{ cv_path: string | null }>(sql`
    with gone as (delete from users where id = ${ctx.user.id} returning id)
    select p.cv_path from gone left join profiles p on p.user_id = gone.id`);
  for (const row of rows) if (row.cv_path) await removeUpload(row.cv_path);
}

/** Writes preference columns, creating the profile row if the user has none yet. */
async function savePreferences(ctx: Ctx, values: Partial<typeof profiles.$inferInsert>): Promise<void> {
  await ctx.db
    .insert(profiles)
    .values({ userId: ctx.user.id, ...values })
    .onConflictDoUpdate({ target: profiles.userId, set: values });
}

/** KI → "Automatisch": the three switches. */
export async function saveAutomation(ctx: Ctx, input: unknown): Promise<void> {
  const { values, errors } = fieldwise(automation, input);
  fail(errors);
  await savePreferences(ctx, {
    aiParsing: values.ai_parsing,
    aiMatching: values.ai_matching,
    detailedSteps: values.detailed_steps,
  });
}

/** Erinnerungen. Without working mail the two mail switches are not offered, and keep their stored value. */
export async function saveNotifications(ctx: Ctx, input: unknown): Promise<void> {
  const { values, errors } = fieldwise(notifications, input);
  fail(errors);
  await savePreferences(ctx, {
    followUpDays: values.follow_up_days,
    ...(env.mailReady ? { weeklyEmail: values.weekly_email, dailyEmail: values.daily_email } : {}),
  });
}

/** "Link erneuern" (Freunde einladen): a new share key; links with the old one stop working. */
export async function rotateInviteKey(ctx: Ctx): Promise<string> {
  const key = randomBytes(12).toString("base64url");
  await ctx.db.update(users).set({ inviteKey: key }).where(eq(users.id, ctx.user.id));
  return key;
}

/** "Link erneuern" (Kalender): a new feed version; subscriptions with the old link lose access. */
export async function rotateCalendarFeed(ctx: Ctx): Promise<void> {
  await ctx.db.update(users).set({ calendarFeedVersion: randomUUID() }).where(eq(users.id, ctx.user.id));
}
