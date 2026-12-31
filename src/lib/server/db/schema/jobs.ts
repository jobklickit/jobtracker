import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  smallint,
  text,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import { users } from "./accounts.ts";
import { at, between, createdAt, id, oneOf, ref, updatedAt } from "./columns.ts";
import { COMMUTE_MODES } from "./profile.ts";

/** Where a job or snapshot came from. `email` is reserved and never written. */
export const SOURCES = ["extension", "paste", "fetch", "link", "shortcut", "manual", "file", "mcp", "email"] as const;
export const AUTHORS = ["user", "ai"] as const;
/** Pipeline order; REJECTED closes. Any status may follow any other. */
export const PIPELINE = ["NEW", "APPLIED", "INTERVIEW", "OFFER"] as const;
export const JOB_STATUSES = [...PIPELINE, "REJECTED"] as const;
export const WORK_MODES = ["", "remote", "hybrid", "onsite", "unknown"] as const;
export const IMPORT_STATES = ["pending", "fetching", "complete", "failed"] as const;
export const NOTE_KINDS = ["note", "link"] as const;
export const SALUTATIONS = ["", "Frau", "Herr"] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

/** A saved job listing and the user's application for it. */
export const jobs = pgTable(
  "jobs",
  {
    id: id(),
    ownerId: ref("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    url: varchar("url", { length: 2000 }).notNull().default(""),
    // Normalised URL, or `manual:<uuid>` for a job without URL (never deduplicates).
    canonicalUrl: varchar("canonical_url", { length: 2000 }).notNull(),
    title: varchar("title", { length: 500 }).notNull().default(""),
    company: varchar("company", { length: 300 }).notNull().default(""),
    location: varchar("location", { length: 300 }).notNull().default(""),
    status: varchar("status", { length: 20 }).$type<JobStatus>().notNull().default("NEW"),
    archivedAt: at("archived_at"),
    applicationDate: date("application_date"),
    interviewDate: date("interview_date"),
    offerDate: date("offer_date"),
    closedDate: date("closed_date"),
    // The pipeline step the job was closed from.
    closedFrom: varchar("closed_from", { length: 20 }).notNull().default(""),
    // Closed by the user, not the company.
    withdrawn: boolean("withdrawn").notNull().default(false),
    offerAcceptedDate: date("offer_accepted_date"),
    workMode: varchar("work_mode", { length: 10 }).notNull().default(""),
    commuteMinutes: smallint("commute_minutes"),
    commuteMode: varchar("commute_mode", { length: 10 }).notNull().default("car"),
    // JSON `[address-or-place, lat, lon]` the estimate was made for (cache key).
    commuteOrigin: varchar("commute_origin", { length: 1000 }).notNull().default(""),
    commuteDestination: varchar("commute_destination", { length: 1000 }).notNull().default(""),
    commuteCheckedAt: at("commute_checked_at"),
    commuteError: varchar("commute_error", { length: 100 }).notNull().default(""),
    tags: jsonb("tags").$type<string[]>().notNull().default([]),
    interest: smallint("interest"),
    lat: doublePrecision("lat"),
    lon: doublePrecision("lon"),
    // The place string last looked up, also when nothing was found.
    geocodedFor: varchar("geocoded_for", { length: 500 }).notNull().default(""),
    listingCheckedAt: at("listing_checked_at"),
    listingUnavailableAt: at("listing_unavailable_at"),
    listingCheckError: varchar("listing_check_error", { length: 300 }).notNull().default(""),
    // have / total over the required requirements; stored when the fit changes so the overview sorts in SQL.
    fitScore: real("fit_score"),
    createdAt: createdAt(),
    // "The user changed the job": background results never touch it.
    updatedAt: updatedAt(),
    // Unread marker: set on the first visit of the job page.
    viewedAt: at("viewed_at"),
  },
  (table) => [
    uniqueIndex("one_job_per_url_per_owner").on(table.ownerId, table.canonicalUrl),
    index("jobs_owner_created_idx").on(table.ownerId, table.createdAt.desc()),
    index("jobs_owner_status_idx").on(table.ownerId, table.status),
    index("jobs_owner_updated_idx").on(table.ownerId, table.updatedAt.desc()),
    index("jobs_listing_checked_idx").on(table.listingCheckedAt),
    index("jobs_commute_checked_idx").on(table.commuteCheckedAt),
    // Start's "Anzeige offline" card: the owner's active jobs whose ad went offline, oldest first.
    index("jobs_owner_unavailable_idx")
      .on(table.ownerId, table.listingUnavailableAt)
      .where(sql`${table.listingUnavailableAt} is not null and ${table.archivedAt} is null`),
    oneOf("jobs_status_check", table.status, JOB_STATUSES),
    oneOf("jobs_closed_from_check", table.closedFrom, ["", ...PIPELINE]),
    oneOf("jobs_work_mode_check", table.workMode, WORK_MODES),
    oneOf("jobs_commute_mode_check", table.commuteMode, COMMUTE_MODES),
    between("jobs_commute_minutes_check", table.commuteMinutes, 1, 1440),
    between("jobs_interest_check", table.interest, 1, 3),
    check("jobs_tags_is_array", sql`jsonb_typeof(${table.tags}) = 'array'`),
  ],
);

/** Immutable captured source material; at most SNAPSHOTS_PER_JOB per job. */
export const jobSnapshots = pgTable(
  "job_snapshots",
  {
    id: id(),
    jobId: ref("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    capturedAt: at("captured_at").notNull().defaultNow(),
    sourceUrl: varchar("source_url", { length: 2000 }).notNull().default(""),
    source: varchar("source", { length: 30 }).notNull().default("extension"),
    pageTitle: varchar("page_title", { length: 500 }).notNull().default(""),
    rawText: text("raw_text").notNull().default(""),
    // The page's JSON-LD blocks as captured (object or list).
    structuredData: jsonb("structured_data").$type<unknown>(),
  },
  (table) => [
    index("job_snapshots_job_idx").on(table.jobId, table.capturedAt.desc()),
    oneOf("job_snapshots_source_check", table.source, SOURCES),
  ],
);

/** What the user sees of fetching a listing by URL. The queue does the work; this keeps state and the reason. */
export const jobImports = pgTable(
  "job_imports",
  {
    id: id(),
    jobId: ref("job_id")
      .notNull()
      .unique()
      .references(() => jobs.id, { onDelete: "cascade" }),
    source: varchar("source", { length: 30 }).notNull().default("link"),
    state: varchar("state", { length: 12 }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    error: text("error").notNull().default(""),
    updatedAt: updatedAt(),
  },
  (table) => [
    oneOf("job_imports_source_check", table.source, SOURCES),
    oneOf("job_imports_state_check", table.state, IMPORT_STATES),
  ],
);

/** Contact person at the employer. */
export const contacts = pgTable(
  "contacts",
  {
    id: id(),
    jobId: ref("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    salutation: varchar("salutation", { length: 10 }).notNull().default(""),
    name: varchar("name", { length: 200 }).notNull(),
    role: varchar("role", { length: 200 }).notNull().default(""),
    email: varchar("email", { length: 254 }).notNull().default(""),
    phone: varchar("phone", { length: 50 }).notNull().default(""),
  },
  (table) => [
    index("contacts_job_idx").on(table.jobId),
    oneOf("contacts_salutation_check", table.salutation, SALUTATIONS),
  ],
);

/**
 * A note: on a job (Notizen card, Gespräch tab) or loose ("ohne Zuordnung"). AI interview-prep raw text is stored as
 * `source = 'ai'` with `is_interview` and is hidden everywhere except the assistant's context.
 */
export const notes = pgTable(
  "notes",
  {
    id: id(),
    ownerId: ref("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    jobId: ref("job_id").references(() => jobs.id, { onDelete: "cascade" }),
    kind: varchar("kind", { length: 8 }).notNull().default("note"),
    title: varchar("title", { length: 200 }).notNull().default(""),
    text: text("text").notNull(),
    pinned: boolean("pinned").notNull().default(false),
    source: varchar("source", { length: 4 }).notNull().default("user"),
    isInterview: boolean("is_interview").notNull().default(false),
    createdAt: createdAt(),
  },
  (table) => [
    index("notes_owner_created_idx").on(table.ownerId, table.createdAt.desc()),
    index("notes_job_idx").on(table.jobId),
    oneOf("notes_kind_check", table.kind, NOTE_KINDS),
    oneOf("notes_source_check", table.source, AUTHORS),
  ],
);
