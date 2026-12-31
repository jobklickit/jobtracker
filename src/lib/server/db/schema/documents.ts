import { boolean, index, jsonb, pgTable, smallint, text, varchar } from "drizzle-orm/pg-core";
import { users } from "./accounts.ts";
import { between, createdAt, id, oneOf, ref, updatedAt } from "./columns.ts";
import { contacts, jobs } from "./jobs.ts";

export const DOCUMENT_KINDS = ["letter", "formal", "text"] as const;
export const LETTER_LANGUAGES = ["de", "en", "fr", "es", "it", "nl", "pt", "pl", "cs", "sv", "da", "no", "fi"] as const;
export const LETTER_PARTS = ["anrede", "motivation", "qualifikation", "passung", "schluss"] as const;
export const CV_LAYOUTS = ["klassisch", "modern", "kompakt"] as const;

/** A job's document: cover letter, formal letter or free text. At most DOCUMENTS_PER_JOB per job. */
export const coverLetters = pgTable(
  "cover_letters",
  {
    id: id(),
    jobId: ref("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    kind: varchar("kind", { length: 10 }).notNull().default("letter"),
    // The subject; a blank letter uses the default subject in its language.
    title: varchar("title", { length: 200 }).notNull().default(""),
    // "" = automatic (German unless the posting is in another language).
    language: varchar("language", { length: 10 }).notNull().default(""),
    text: text("text").notNull().default(""),
    contactId: ref("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    // Ticked parts of the letter guide.
    outline: jsonb("outline").$type<string[]>().notNull().default([]),
    wordTarget: smallint("word_target"),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("cover_letters_job_idx").on(table.jobId),
    oneOf("cover_letters_kind_check", table.kind, DOCUMENT_KINDS),
    oneOf("cover_letters_language_check", table.language, ["", ...LETTER_LANGUAGES]),
    between("cover_letters_word_target_check", table.wordTarget, 50, 2000),
  ],
);

/** An earlier text of a document; immutable, at most LETTER_VERSIONS kept per document. */
export const coverLetterVersions = pgTable(
  "cover_letter_versions",
  {
    id: id(),
    letterId: ref("letter_id")
      .notNull()
      .references(() => coverLetters.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    createdAt: createdAt(),
  },
  (table) => [index("cover_letter_versions_letter_idx").on(table.letterId, table.createdAt.desc())],
);

/** A reusable letter text; at most LETTER_TEMPLATES per user. */
export const letterTemplates = pgTable(
  "letter_templates",
  {
    id: id(),
    ownerId: ref("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 120 }).notNull(),
    kind: varchar("kind", { length: 10 }).notNull().default("letter"),
    text: text("text").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("letter_templates_owner_idx").on(table.ownerId, table.createdAt.desc()),
    oneOf("letter_templates_kind_check", table.kind, DOCUMENT_KINDS),
  ],
);

export type TailoredCvData = Partial<{
  headline: string;
  summary: string;
  experience: { id: number; description: string }[];
  education: { id: number; description: string }[];
  skills: string[];
}>;
export type TailoredCvChange = { key: string; title: string; why: string; applied: boolean };

/** The CV tailored to one job; ids in `data` point at the profile's experiences and educations. */
export const tailoredCvs = pgTable(
  "tailored_cvs",
  {
    id: id(),
    jobId: ref("job_id")
      .notNull()
      .unique()
      .references(() => jobs.id, { onDelete: "cascade" }),
    data: jsonb("data").$type<TailoredCvData>().notNull().default({}),
    changes: jsonb("changes").$type<TailoredCvChange[]>().notNull().default([]),
    layout: varchar("layout", { length: 10 }).notNull().default("klassisch"),
    length: smallint("length").notNull().default(1),
    language: varchar("language", { length: 2 }).notNull().default("de"),
    // Send the profile's uploaded CV instead.
    useUpload: boolean("use_upload").notNull().default(false),
    updatedAt: updatedAt(),
  },
  (table) => [
    oneOf("tailored_cvs_layout_check", table.layout, CV_LAYOUTS),
    oneOf("tailored_cvs_language_check", table.language, ["de", "en"]),
    between("tailored_cvs_length_check", table.length, 1, 2),
  ],
);
