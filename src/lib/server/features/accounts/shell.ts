import { randomBytes } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { suggestions, users } from "../../db/schema/index.ts";

/** What the app chrome around every signed-in page needs. Labels and links are the component's business. */
export interface ShellData {
  firstName: string;
  isStaff: boolean;
  openSuggestions: number;
  inviteKey: string;
  /** False until the address is confirmed: the shell shows a notice with "E-Mail erneut senden". */
  emailVerified: boolean;
}

/** The user's share-link key, created on first use. */
export async function ensureInviteKey(ctx: Ctx): Promise<string> {
  const [row] = await ctx.db.select({ key: users.inviteKey }).from(users).where(eq(users.id, ctx.user.id));
  if (row?.key) return row.key;
  const key = randomBytes(12).toString("base64url");
  // Only set it when still empty, so two parallel first loads agree on one key.
  await ctx.db
    .update(users)
    .set({ inviteKey: key })
    .where(and(eq(users.id, ctx.user.id), isNull(users.inviteKey)));
  const [stored] = await ctx.db.select({ key: users.inviteKey }).from(users).where(eq(users.id, ctx.user.id));
  return stored?.key ?? key;
}

/** One query: the open-suggestion count with the share-link key (created on the first page ever shown) and whether the
 *  address is confirmed. */
export async function shellData(ctx: Ctx): Promise<ShellData> {
  const [row] = await ctx.db
    .select({
      inviteKey: users.inviteKey,
      emailVerified: users.emailVerified,
      open: sql<number>`(select count(*) from ${suggestions} where ${suggestions.ownerId} = ${ctx.user.id} and ${suggestions.dismissedAt} is null)`.mapWith(
        Number,
      ),
    })
    .from(users)
    .where(eq(users.id, ctx.user.id));
  return {
    firstName: ctx.user.firstName,
    isStaff: ctx.user.isStaff,
    openSuggestions: row?.open ?? 0,
    inviteKey: row?.inviteKey ?? (await ensureInviteKey(ctx)),
    emailVerified: row?.emailVerified ?? true,
  };
}
