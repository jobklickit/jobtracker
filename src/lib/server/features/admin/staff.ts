// The staff gate of /admin. To anyone else the area does not exist: 404, not 403 (brief rule 3).
import { eq } from "drizzle-orm";
import type { Ctx, SessionUser } from "../../context.ts";
import type { Db } from "../../db/client.ts";
import { users } from "../../db/schema/index.ts";
import { NotFoundError } from "../../errors.ts";

/** Throws NotFoundError unless the context's user is staff. Every admin query and command calls it. */
export function requireStaff(ctx: Ctx): void {
  if (!ctx.user?.isStaff) throw new NotFoundError();
}

/** The context for an admin route; signed-out visitors and non-staff get NotFoundError. */
export function staffContext(db: Db, user: SessionUser | null): Ctx {
  if (!user?.isStaff) throw new NotFoundError();
  return { db, user };
}

/** Superuser rights (the session user doesn't carry them): the AI allowance actions need them. */
export async function isSuperuser(ctx: Ctx): Promise<boolean> {
  requireStaff(ctx);
  const [row] = await ctx.db
    .select({ isSuperuser: users.isSuperuser, isActive: users.isActive })
    .from(users)
    .where(eq(users.id, ctx.user.id));
  return Boolean(row?.isSuperuser && row.isActive);
}

export async function requireSuperuser(ctx: Ctx): Promise<void> {
  if (!(await isSuperuser(ctx))) throw new NotFoundError();
}
