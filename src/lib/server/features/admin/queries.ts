// Reads of the staff area: the user and feedback lists. In a search
// every word must match one of the searched fields, case-insensitively.
import { and, asc, count, desc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { listQuery, PAGE_SIZE } from "../../../schemas/admin.ts";
import type { Ctx } from "../../context.ts";
import { aiAllowances, aiUsage, feedback, jobs, users } from "../../db/schema/index.ts";
import { requireStaff } from "./staff.ts";

type Column = Parameters<typeof ilike>[0];

/** Every word of `q` must match at least one of `columns`. */
function search(q: string, columns: Column[]): SQL | undefined {
  const words = q.split(/\s+/).filter(Boolean);
  if (!words.length) return undefined;
  return and(
    ...words.map((word) => {
      const pattern = `%${word.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
      return or(...columns.map((column) => ilike(column, pattern)));
    }),
  );
}

function paging(page: number, total: number) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const current = Math.min(page, pages);
  return { page: current, pages, total, offset: (current - 1) * PAGE_SIZE };
}

const tokens = sql`${aiUsage.promptTokens} + ${aiUsage.completionTokens}`;

/**
 * Users, ordered by e-mail, with extra columns: jobs, tokens in the last 30
 * days and overall, requests on the shared key, free tokens used this period, unlimited shared AI (staff always) and
 * who invited them.
 */
export async function listUsers(ctx: Ctx, input: unknown, now = new Date()) {
  requireStaff(ctx);
  const { q, page } = listQuery.parse(input);
  const where = search(q, [users.email, users.firstName, users.lastName]);
  const [{ total } = { total: 0 }] = await ctx.db.select({ total: count() }).from(users).where(where);
  const pager = paging(page, total);
  const inviter = alias(users, "inviter");
  const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const rows = await ctx.db
    .select({
      id: users.id,
      email: users.email,
      firstName: users.firstName,
      lastName: users.lastName,
      isActive: users.isActive,
      isStaff: users.isStaff,
      isSuperuser: users.isSuperuser,
      createdAt: users.createdAt,
      lastLogin: users.lastLogin,
      invitedBy: sql<string | null>`${inviter.email}`,
      jobs: sql<number>`(select count(*) from ${jobs} where ${jobs.ownerId} = ${users.id})`.mapWith(Number),
      tokensMonth: sql<number>`(select coalesce(sum(${tokens}), 0) from ${aiUsage}
        where ${aiUsage.userId} = ${users.id} and ${aiUsage.createdAt} >= ${since})`.mapWith(Number),
      tokensTotal: sql<number>`(select coalesce(sum(${tokens}), 0) from ${aiUsage}
        where ${aiUsage.userId} = ${users.id})`.mapWith(Number),
      sharedRequests: sql<number>`(select count(*) from ${aiUsage}
        where ${aiUsage.userId} = ${users.id} and ${aiUsage.sharedKey})`.mapWith(Number),
      allowanceUsed: sql<number>`coalesce(${aiAllowances.sharedTokens}, 0)`.mapWith(Number),
      unlimitedAi: sql<boolean>`${users.isStaff} or coalesce(${aiAllowances.unlimited}, false)`,
    })
    .from(users)
    .leftJoin(inviter, eq(inviter.id, users.invitedById))
    .leftJoin(aiAllowances, eq(aiAllowances.userId, users.id))
    .where(where)
    .orderBy(asc(users.email))
    .limit(PAGE_SIZE)
    .offset(pager.offset);
  return { rows, q, page: pager.page, pages: pager.pages, total };
}

/** App feedback, newest first, searchable by text, the author's e-mail and the page. */
export async function listFeedback(ctx: Ctx, input: unknown) {
  requireStaff(ctx);
  const { q, page } = listQuery.parse(input);
  const where = search(q, [feedback.text, users.email, feedback.page]);
  const [{ total } = { total: 0 }] = await ctx.db
    .select({ total: count() })
    .from(feedback)
    .innerJoin(users, eq(users.id, feedback.userId))
    .where(where);
  const pager = paging(page, total);
  const rows = await ctx.db
    .select({
      id: feedback.id,
      createdAt: feedback.createdAt,
      user: sql<string>`${users.email}`,
      page: feedback.page,
      text: feedback.text,
    })
    .from(feedback)
    .innerJoin(users, eq(users.id, feedback.userId))
    .where(where)
    .orderBy(desc(feedback.createdAt), desc(feedback.id))
    .limit(PAGE_SIZE)
    .offset(pager.offset);
  return { rows, q, page: pager.page, pages: pager.pages, total };
}
