import { boolean, index, pgTable, smallint, text, time, varchar } from "drizzle-orm/pg-core";
import { AUTHORS, contacts, jobs, notes } from "./jobs.ts";
import { between, createdAt, id, oneOf, ref, updatedAt } from "./columns.ts";
import { jobActions } from "./planner.ts";

export const INTERVIEW_ITEM_KINDS = ["question", "ask"] as const;
export const INTERVIEW_MODES = ["site", "video", "phone"] as const;

/** One interview round of a job; at most INTERVIEW_ROUNDS_PER_JOB. Date and start time live on the appointment. */
export const interviewRounds = pgTable(
  "interview_rounds",
  {
    id: id(),
    jobId: ref("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 60 }).notNull().default("Erstgespräch"),
    position: smallint("position").notNull().default(0),
    appointmentId: ref("appointment_id")
      .unique()
      .references(() => jobActions.id, { onDelete: "set null" }),
    endTime: time("end_time"),
    mode: varchar("mode", { length: 8 }).notNull().default("video"),
    // Address, call link, or who calls.
    location: varchar("location", { length: 300 }).notNull().default(""),
    contactId: ref("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    // "Wie lief's?"
    reflection: text("reflection").notNull().default(""),
    rating: smallint("rating"),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("interview_rounds_job_idx").on(table.jobId, table.position),
    oneOf("interview_rounds_mode_check", table.mode, INTERVIEW_MODES),
    between("interview_rounds_rating_check", table.rating, 1, 5),
  ],
);

/** A question to prepare, or one to ask. AI suggestions wait with `selected = false`. */
export const interviewItems = pgTable(
  "interview_items",
  {
    id: id(),
    jobId: ref("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    // Null: the job's first round.
    roundId: ref("round_id").references(() => interviewRounds.id, { onDelete: "cascade" }),
    kind: varchar("kind", { length: 12 }).notNull().default("question"),
    prompt: text("prompt").notNull(),
    tip: text("tip").notNull().default(""),
    answer: text("answer").notNull().default(""),
    prepared: boolean("prepared").notNull().default(false),
    selected: boolean("selected").notNull().default(true),
    source: varchar("source", { length: 4 }).notNull().default("user"),
    // The job requirement an AI question is about.
    requirement: varchar("requirement", { length: 200 }).notNull().default(""),
    // The raw AI prep note; read only by the assistant workspace.
    sourceNoteId: ref("source_note_id").references(() => notes.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("interview_items_job_idx").on(table.jobId, table.createdAt),
    oneOf("interview_items_kind_check", table.kind, INTERVIEW_ITEM_KINDS),
    oneOf("interview_items_source_check", table.source, AUTHORS),
  ],
);
