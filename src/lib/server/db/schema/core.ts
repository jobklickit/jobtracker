import { bigint, char, index, jsonb, pgTable, primaryKey, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { users } from "./accounts.ts";
import { createdAt, id, ref } from "./columns.ts";

/** App feedback from the feedback form, with the page it was opened from. */
export const feedback = pgTable("feedback", {
  id: id(),
  userId: ref("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  page: varchar("page", { length: 500 }).notNull().default(""),
  text: text("text").notNull(),
  createdAt: createdAt(),
});

/**
 * Makes creates safe to retry (brief rule 9). A client sends a key with a create that must not duplicate; the first
 * request stores its result here and a retry with the same key gets that result back. `fingerprint` detects a reused
 * key with a different request. Replaces the old note client ids, document request receipts and similar schemes.
 */
export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    userId: ref("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    key: uuid("key").notNull(),
    operation: varchar("operation", { length: 40 }).notNull(),
    fingerprint: varchar("fingerprint", { length: 64 }).notNull(),
    result: jsonb("result").$type<unknown>(),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.key] })],
);

/**
 * Fixed-window rate limit counters shared by every process. `key` is
 * the SHA-256 of "<limit key>:<period seconds>:<window number>"; one atomic upsert per hit, saturating at limit + 1.
 * Rows past `expires_at` (end of their window plus 5 seconds) are deleted on a schedule.
 */
export const rateLimitCounters = pgTable(
  "rate_limit_counters",
  {
    key: char("key", { length: 64 }).primaryKey(),
    hits: bigint("hits", { mode: "number" }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("rate_limit_counters_expires_idx").on(table.expiresAt)],
);
