// Writes of the staff area: activate and deactivate accounts, and the AI allowance
// actions. Each returns the notices for the next page.
import { and, asc, eq, inArray } from "drizzle-orm";
import * as schemas from "../../../schemas/admin.ts";
import { weekStart } from "../../ai/budget.ts";
import type { Ctx } from "../../context.ts";
import { aiAllowances, users } from "../../db/schema/index.ts";
import { parse } from "../../errors.ts";
import type { Flash } from "../../http/flash.ts";
import { endSessions } from "../accounts/credentials.ts";
import { isSuperuser, requireStaff, requireSuperuser } from "./staff.ts";

export { weekStart };

/** The users among `ids`. */
async function existingUsers(ctx: Ctx, ids: number[]) {
  return ctx.db
    .select({ id: users.id, isStaff: users.isStaff })
    .from(users)
    .where(inArray(users.id, ids))
    .orderBy(asc(users.id));
}

export async function setUsersActive(ctx: Ctx, input: unknown): Promise<{ notices: Flash[] }> {
  requireStaff(ctx);
  const { id, active } = parse(schemas.setUsersActive, input);
  // Staff and superuser accounts are a superuser's to switch; plain staff
  // leave them untouched.
  const mayChangeStaff = await isSuperuser(ctx);
  const changed = await ctx.db
    .update(users)
    .set({ isActive: active })
    .where(
      mayChangeStaff
        ? inArray(users.id, id)
        : and(inArray(users.id, id), eq(users.isStaff, false), eq(users.isSuperuser, false)),
    )
    .returning({ id: users.id });
  // A deactivated account is signed out everywhere at once.
  if (!active) for (const row of changed) await endSessions(ctx.db, row.id);
  console.info(
    `admin: user ${ctx.user.id} ${active ? "activated" : "deactivated"} users ${changed.map((row) => row.id).join(", ")}`,
  );
  return {
    notices: [
      {
        text: `${changed.length} ${changed.length === 1 ? "Konto" : "Konten"} ${active ? "aktiviert" : "deaktiviert"}.`,
        kind: "success",
      },
    ],
  };
}

const ALLOWANCE = {
  reset: "KI-Tokenkontingent zurückgesetzt",
  unlimited: "Unbegrenzten KI-Zugang erlaubt",
  limited: "Normales KI-Freikontingent aktiviert",
} as const;

/**
 * The old user admin's AI actions, superusers only: reset the weekly token allowance (tokens and calls to 0, period
 * this week), allow unlimited shared AI, or restore the normal allowance. A missing allowance row is created. The
 * usage history stays. Each change is logged per user.
 */
export async function changeAiAllowance(ctx: Ctx, input: unknown, now = new Date()): Promise<{ notices: Flash[] }> {
  requireStaff(ctx);
  await requireSuperuser(ctx);
  const { id, change } = parse(schemas.changeAiAllowance, input);
  const targets = await existingUsers(ctx, id);
  const period = weekStart(now);
  const values =
    change === "reset"
      ? { sharedTokens: 0, sharedCalls: 0, sharedTokensPeriod: period }
      : { unlimited: change === "unlimited" };
  await ctx.db.transaction(async (tx) => {
    for (const target of targets) {
      await tx
        .insert(aiAllowances)
        .values({ userId: target.id, sharedTokensPeriod: period, ...values })
        .onConflictDoUpdate({ target: aiAllowances.userId, set: values });
      console.info(`admin: user ${ctx.user.id}: ${ALLOWANCE[change]} for user ${target.id}`);
    }
  });
  const notices: Flash[] = [
    { text: `${ALLOWANCE[change]}: ${targets.length} Benutzer. Nutzungsverlauf bleibt erhalten.`, kind: "success" },
  ];
  if (change === "limited" && targets.some((target) => target.isStaff))
    notices.push({ text: "Administratoren haben weiterhin unbegrenzten gemeinsamen KI-Zugang.", kind: "warning" });
  return { notices };
}
