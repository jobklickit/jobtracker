import { jsonb, numeric, pgTable, primaryKey, text, varchar } from "drizzle-orm/pg-core";
import { at, oneOf, ref, updatedAt } from "./columns.ts";
import { jobSnapshots, jobs } from "./jobs.ts";

/**
 * Every analysis result has the same life cycle. `input_fingerprint` is a hash of the inputs plus a per-result
 * version constant: when a prompt, parser or the inputs change, the fingerprint differs and the result is stale.
 */
export const RESULT_STATUSES = ["missing", "pending", "ready", "failed", "stale"] as const;
export type ResultStatus = (typeof RESULT_STATUSES)[number];

export const SKILL_CATEGORIES = ["education", "experience", "expertise", "tools", "languages", "personal"] as const;
export type Skill = { name: string; category: (typeof SKILL_CATEGORIES)[number] };

/** The parsed listing of a job's latest snapshot: one row per job, updated in place. */
export const jobAnalysis = pgTable(
  "job_analysis",
  {
    jobId: ref("job_id")
      .primaryKey()
      .references(() => jobs.id, { onDelete: "cascade" }),
    snapshotId: ref("snapshot_id").references(() => jobSnapshots.id, { onDelete: "set null" }),
    status: varchar("status", { length: 10 }).$type<ResultStatus>().notNull().default("pending"),
    error: text("error").notNull().default(""),
    inputFingerprint: varchar("input_fingerprint", { length: 64 }).notNull().default(""),
    title: varchar("title", { length: 500 }).notNull().default(""),
    company: varchar("company", { length: 300 }).notNull().default(""),
    location: varchar("location", { length: 300 }).notNull().default(""),
    // HTML; sanitised on every render, never trusted.
    description: text("description").notNull().default(""),
    // Comma list of schema.org codes (FULL_TIME, PART_TIME, …).
    employmentType: varchar("employment_type", { length: 100 }).notNull().default(""),
    remoteType: varchar("remote_type", { length: 20 }).notNull().default(""),
    salaryMin: numeric("salary_min", { precision: 12, scale: 2 }),
    salaryMax: numeric("salary_max", { precision: 12, scale: 2 }),
    salaryCurrency: varchar("salary_currency", { length: 3 }).notNull().default(""),
    // How title and description were obtained: "json-ld", "page-title"/"page-text" or "llm".
    source: varchar("source", { length: 12 }).notNull().default(""),
    descriptionSource: varchar("description_source", { length: 12 }).notNull().default(""),
    // JSON-LD datePosted / validThrough as captured; validThrough drives the deadline.
    datePosted: varchar("date_posted", { length: 40 }),
    validThrough: varchar("valid_through", { length: 40 }),
    contractTerm: varchar("contract_term", { length: 60 }).notNull().default(""),
    // "provider:model" when an LLM structured the page.
    llmModel: varchar("llm_model", { length: 260 }).notNull().default(""),
    updatedAt: updatedAt(),
  },
  (table) => [
    oneOf("job_analysis_status_check", table.status, RESULT_STATUSES),
    oneOf("job_analysis_remote_type_check", table.remoteType, ["", "remote", "hybrid", "onsite"]),
  ],
);

export const RESULT_KINDS = ["requirements", "digest", "company_brief", "fit", "wish_fit"] as const;
export type ResultKind = (typeof RESULT_KINDS)[number];

export type RequirementsData = { required: Skill[]; optional: Skill[] };
export type DigestData = {
  role: string;
  key_passages: string[];
  boilerplate: string[];
  terms: { term: string; meaning: string; in_role: string }[];
};
export type CompanyBriefData = { about: string; facts: string[]; contact: { name: string; role: string } | null };
export type FitData = {
  items: Record<string, { status: "belegt" | "teilweise" | "offen"; source: string; evidence: string; note: string }>;
};
export type WishFitData = { matched: Record<string, string> };
export type ResultData = {
  requirements: RequirementsData;
  digest: DigestData;
  company_brief: CompanyBriefData;
  fit: FitData;
  wish_fit: WishFitData;
};

/**
 * One AI result per job and kind. Each row is written by a single UPDATE, so the worker and the web process never
 * overwrite each other's results (the old code read-modified-wrote one JSON blob).
 */
export const analysisResults = pgTable(
  "analysis_results",
  {
    jobId: ref("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    kind: varchar("kind", { length: 20 }).$type<ResultKind>().notNull(),
    status: varchar("status", { length: 10 }).$type<ResultStatus>().notNull().default("missing"),
    // User-readable reason when status is "failed".
    error: text("error").notNull().default(""),
    inputFingerprint: varchar("input_fingerprint", { length: 64 }).notNull().default(""),
    data: jsonb("data").$type<ResultData[ResultKind]>(),
    // "provider:model" that produced the data.
    model: varchar("model", { length: 260 }).notNull().default(""),
    readyAt: at("ready_at"),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.jobId, table.kind] }),
    oneOf("analysis_results_kind_check", table.kind, RESULT_KINDS),
    oneOf("analysis_results_status_check", table.status, RESULT_STATUSES),
  ],
);
