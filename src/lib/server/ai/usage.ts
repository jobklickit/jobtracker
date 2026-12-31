// The usage history a user sees: this calendar month's requests that ran, and the
// most frequent kinds. Kinds are counted per (action, schema name) in SQL and merged by their German label.
import { and, count, eq, gte } from "drizzle-orm";
import { usageLabel } from "../../copy/ai.ts";
import type { Ctx } from "../context.ts";
import { aiUsage } from "../db/schema/index.ts";
import { berlinMidnight } from "./budget.ts";

export interface UsageMonth {
  requests: number;
  top: { label: string; count: number }[];
}

export async function usageMonth(ctx: Ctx, { top = 3, now = new Date() } = {}): Promise<UsageMonth> {
  const today = now.toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
  const rows = await ctx.db
    .select({ action: aiUsage.action, task: aiUsage.task, n: count() })
    .from(aiUsage)
    .where(
      and(
        eq(aiUsage.userId, ctx.user.id),
        eq(aiUsage.blocked, ""),
        gte(aiUsage.createdAt, berlinMidnight(`${today.slice(0, 7)}-01`)),
      ),
    )
    .groupBy(aiUsage.action, aiUsage.task);
  const kinds = new Map<string, number>();
  for (const row of rows) {
    const label = usageLabel(row.action, row.task);
    kinds.set(label, (kinds.get(label) ?? 0) + row.n);
  }
  const sorted = [...kinds].sort(([a, x], [b, y]) => y - x || a.localeCompare(b, "de"));
  return {
    requests: sorted.reduce((sum, [, n]) => sum + n, 0),
    top: sorted.slice(0, top).map(([label, n]) => ({ label, count: n })),
  };
}
