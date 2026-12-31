import { sql } from "drizzle-orm";
import { bigint, boolean, date, index, integer, pgTable, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";
import { users } from "./accounts.ts";
import { at, createdAt, id, oneOf, ref } from "./columns.ts";
import { jobs } from "./jobs.ts";

export const TASK_GROUPS = ["capture", "profile", "matching", "summary", "writing", "interview", "workspace"] as const;

/**
 * A user's own AI configuration (BYOK), or with `user_id` null the one shared configuration managed by staff.
 * `api_key` is encrypted at rest with a key from the environment and never sent to the browser.
 */
export const llmSettings = pgTable(
  "llm_settings",
  {
    id: id(),
    userId: ref("user_id")
      .unique()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: varchar("provider", { length: 50 }).notNull().default(""),
    model: varchar("model", { length: 200 }).notNull().default(""),
    apiKey: varchar("api_key", { length: 2000 }).notNull().default(""),
    // Only for self-hosted or OpenAI-compatible endpoints; must be allow-listed.
    apiBase: varchar("api_base", { length: 200 }).notNull().default(""),
  },
  // Exactly one shared row.
  (table) => [
    uniqueIndex("llm_settings_one_shared")
      .on(sql`(${table.userId} is null)`)
      .where(sql`${table.userId} is null`),
  ],
);

/** Staff override of the shared model for one task group. */
export const llmTaskRoutes = pgTable(
  "llm_task_routes",
  {
    id: id(),
    task: varchar("task", { length: 20 }).notNull().unique(),
    enabled: boolean("enabled").notNull().default(false),
    provider: varchar("provider", { length: 50 }).notNull(),
    model: varchar("model", { length: 200 }).notNull(),
    // Blank: use the shared row's key, only if provider and base URL are identical.
    apiKey: varchar("api_key", { length: 2000 }).notNull().default(""),
    apiBase: varchar("api_base", { length: 200 }).notNull().default(""),
  },
  (table) => [oneOf("llm_task_routes_task_check", table.task, TASK_GROUPS)],
);

/** One row per LLM call, or per refused request (`blocked` set, no tokens). */
export const aiUsage = pgTable(
  "ai_usage",
  {
    id: id(),
    userId: ref("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    // The output schema's name (JobFields, CVFields, …).
    task: varchar("task", { length: 50 }).notNull().default(""),
    provider: varchar("provider", { length: 50 }).notNull().default(""),
    model: varchar("model", { length: 200 }).notNull().default(""),
    // Paid by the operator.
    sharedKey: boolean("shared_key").notNull().default(false),
    promptTokens: integer("prompt_tokens").notNull().default(0),
    completionTokens: integer("completion_tokens").notNull().default(0),
    // The provider reported no usage; tokens are a byte-based estimate.
    usageEstimated: boolean("usage_estimated").notNull().default(false),
    // The LLM function name (profile_fit, …); labels are derived from it.
    action: varchar("action", { length: 50 }).notNull().default(""),
    // Ran without a click (worker, extension scan).
    automatic: boolean("automatic").notNull().default(false),
    blocked: varchar("blocked", { length: 100 }).notNull().default(""),
    jobId: ref("job_id").references(() => jobs.id, { onDelete: "set null" }),
  },
  (table) => [index("ai_usage_user_created_idx").on(table.userId, table.createdAt.desc())],
);

/** Per-user budget on the shared key; created lazily. */
export const aiAllowances = pgTable("ai_allowances", {
  id: id(),
  userId: ref("user_id")
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: "cascade" }),
  // Statistic only (count of metered operations), never a limit.
  sharedCalls: integer("shared_calls").notNull().default(0),
  sharedTokens: bigint("shared_tokens", { mode: "number" }).notNull().default(0),
  // Monday of the week `shared_tokens` counts (Europe/Berlin).
  sharedTokensPeriod: date("shared_tokens_period").notNull(),
  // At most one metered shared-key operation per account at a time; expires after 10 minutes.
  sharedLease: uuid("shared_lease"),
  sharedLeaseUntil: at("shared_lease_until"),
  unlimited: boolean("unlimited").notNull().default(false),
});
