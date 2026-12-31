import { sql } from "drizzle-orm";
import { boolean, check, date, index, pgTable, time, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { users } from "./accounts.ts";
import { at, id, oneOf, ref } from "./columns.ts";
import { jobs } from "./jobs.ts";

export const SUGGESTION_KEYS = ["receipt", "prepare", "followup", "review"] as const;
export const TASK_CATEGORIES = ["general", "documents", "interview", "followup"] as const;
export const REMINDERS = ["day", "before", "none"] as const;

/** A task: a suggested application step, the user's own task on a job, or a general task without a job. */
export const jobActions = pgTable(
  "job_actions",
  {
    id: id(),
    ownerId: ref("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // Null: a general task.
    jobId: ref("job_id").references(() => jobs.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 200 }).notNull(),
    dueDate: date("due_date"),
    // Appointments only; always null without a date.
    dueTime: time("due_time"),
    // This task is an interview appointment (an interview round's date and time); listed under "Gespräch".
    // Independent of `category`, the user's own "Gehört zu" label: a task can belong to "interview" without being
    // the appointment.
    isInterview: boolean("is_interview").notNull().default(false),
    completed: boolean("completed").notNull().default(false),
    // Set for suggested steps, "" for own tasks.
    suggestionKey: varchar("suggestion_key", { length: 40 }).notNull().default(""),
    // The user touched a suggested step: its date is no longer synced and it stays visible.
    modified: boolean("modified").notNull().default(false),
    // A "deleted" suggested step, kept so it is not created again.
    dismissed: boolean("dismissed").notNull().default(false),
    category: varchar("category", { length: 10 }).notNull().default("general"),
    remind: varchar("remind", { length: 6 }).notNull().default("none"),
    // Reset whenever due date, time or reminder change.
    remindedAt: at("reminded_at"),
  },
  (table) => [
    uniqueIndex("one_suggestion_per_job")
      .on(table.jobId, table.suggestionKey)
      .where(sql`${table.suggestionKey} <> ''`),
    index("job_actions_owner_due_idx").on(table.ownerId, table.dueDate),
    index("job_actions_job_idx").on(table.jobId),
    // A suggested step, or the Gespräch tab's "Dankesmail" task of a round (`interview-thanks-<round id>`).
    check(
      "job_actions_suggestion_key_check",
      sql`${table.suggestionKey} in (${sql.raw(["", ...SUGGESTION_KEYS].map((key) => `'${key}'`).join(", "))}) or ${table.suggestionKey} ~ '^interview-thanks-[0-9]+$'`,
    ),
    oneOf("job_actions_category_check", table.category, TASK_CATEGORIES),
    oneOf("job_actions_remind_check", table.remind, REMINDERS),
  ],
);
