import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  doublePrecision,
  index,
  jsonb,
  pgTable,
  smallint,
  text,
  varchar,
} from "drizzle-orm/pg-core";
import { users } from "./accounts.ts";
import { between, id, oneOf, ref } from "./columns.ts";

export const COMMUTE_MODES = ["transit", "bike", "car", "walk"] as const;
export const WORK_MODE_PREFERENCES = ["", "hybrid", "remote", "onsite"] as const;
export const LISTING_FILTER_MODES = ["mute", "hide", "show"] as const;
export const WRITING_STYLES = ["sachlich", "persoenlich", "selbstbewusst", "knapp", "locker"] as const;
export const LETTER_FONTS = ["Libertinus Serif", "Liberation Sans", "New Computer Modern"] as const;
export const FOLLOW_UP_DAYS = [0, 10, 14, 21] as const;

export type SkillMeta = Record<string, { group?: string; level?: string }>;
export type LearnedExclusions = { terms: string[]; rejected: string[]; from: number };
export type InterestMap = {
  suggestions: { term: string; near: string[]; reason: string; examples: string[] }[];
  dismissed: string[];
};
export type CvExperience = {
  title: string;
  company: string;
  location: string;
  start: string;
  end: string;
  description: string;
};
export type CvEducation = {
  institution: string;
  degree: string;
  location: string;
  start: string;
  end: string;
  description: string;
};
/** The CV draft read during onboarding, plus flags of the onboarding flow. */
export type OnboardingCvData = Partial<{
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  website: string;
  street: string;
  postal_code: string;
  city: string;
  country: string;
  skills: string[];
  experience: CvExperience[];
  education: CvEducation[];
  _revision: string;
  _source_file: string;
  _reviewed: boolean;
  _step_done: boolean;
  _skip_import: boolean;
  _questions_done: boolean;
  /** The last CV reading task (features/profile/cv-read.ts): running, failed with a message, or done. */
  _read: CvRead;
}>;
/** A CV reading task's state: `draft` reads for the onboarding review, `import` merges into the profile. */
export type CvRead = {
  state: "pending" | "failed" | "done";
  mode: "draft" | "import";
  /** The CV path it reads; a newer upload makes its result void. */
  file: string;
  /** The notice or the failure to show (German). */
  message: string;
  /** ISO timestamp of the request or the result. */
  at: string;
};
/** The last finder search; owned by the finder feature. */
export type FinderSearch = Record<string, unknown>;

/** One per user: contact details, CV material, search wishes and preferences. */
export const profiles = pgTable(
  "profiles",
  {
    id: id(),
    userId: ref("user_id")
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: "cascade" }),
    email: varchar("email", { length: 254 }).notNull().default(""),
    phone: varchar("phone", { length: 50 }).notNull().default(""),
    street: varchar("street", { length: 200 }).notNull().default(""),
    postalCode: varchar("postal_code", { length: 20 }).notNull().default(""),
    city: varchar("city", { length: 100 }).notNull().default(""),
    country: varchar("country", { length: 100 }).notNull().default(""),
    website: varchar("website", { length: 200 }).notNull().default(""),
    skills: jsonb("skills").$type<string[]>().notNull().default([]),
    skillMeta: jsonb("skill_meta").$type<SkillMeta>().notNull().default({}),
    wantedJobTypes: jsonb("wanted_job_types").$type<string[]>().notNull().default([]),
    wantedFields: jsonb("wanted_fields").$type<string[]>().notNull().default([]),
    excludedKeywords: jsonb("excluded_keywords").$type<string[]>().notNull().default([]),
    searchNotes: text("search_notes").notNull().default(""),
    maxCommuteMinutes: smallint("max_commute_minutes"),
    commuteMode: varchar("commute_mode", { length: 10 }).notNull().default(""),
    workModePreference: varchar("work_mode_preference", { length: 10 }).notNull().default(""),
    searchRadiusKm: smallint("search_radius_km"),
    learnedExclusions: jsonb("learned_exclusions")
      .$type<LearnedExclusions>()
      .notNull()
      .default({ terms: [], rejected: [], from: 0 }),
    weeklyEmail: boolean("weekly_email").notNull().default(false),
    weeklyEmailWeek: varchar("weekly_email_week", { length: 10 }).notNull().default(""),
    dailyEmail: boolean("daily_email").notNull().default(false),
    dailyEmailDay: date("daily_email_day"),
    followUpDays: smallint("follow_up_days").notNull().default(14),
    detailedSteps: boolean("detailed_steps").notNull().default(true),
    onboardingCvData: jsonb("onboarding_cv_data").$type<OnboardingCvData>().notNull().default({}),
    interestMap: jsonb("interest_map").$type<InterestMap>().notNull().default({ suggestions: [], dismissed: [] }),
    // 1–4: in the question flow, 5: done. Profiles created other than by registration count as done.
    onboardingStep: smallint("onboarding_step").notNull().default(5),
    listingFilterMode: varchar("listing_filter_mode", { length: 4 }).notNull().default("mute"),
    // Path of the uploaded CV relative to the uploads volume: `cv/<user_id>/<file name>`.
    cvPath: varchar("cv_path", { length: 300 }).notNull().default(""),
    lat: doublePrecision("lat"),
    lon: doublePrecision("lon"),
    geocodedFor: varchar("geocoded_for", { length: 500 }).notNull().default(""),
    writingStyle: varchar("writing_style", { length: 20 }).notNull().default("sachlich"),
    writingNotes: text("writing_notes").notNull().default(""),
    letterFont: varchar("letter_font", { length: 40 }).notNull().default("Liberation Sans"),
    aiParsing: boolean("ai_parsing").notNull().default(true),
    aiMatching: boolean("ai_matching").notNull().default(true),
    weeklyGoal: smallint("weekly_goal").notNull().default(3),
    finderSearch: jsonb("finder_search").$type<FinderSearch>().notNull().default({}),
  },
  (table) => [
    oneOf("profiles_commute_mode_check", table.commuteMode, ["", ...COMMUTE_MODES]),
    oneOf("profiles_work_mode_preference_check", table.workModePreference, WORK_MODE_PREFERENCES),
    oneOf("profiles_listing_filter_mode_check", table.listingFilterMode, LISTING_FILTER_MODES),
    oneOf("profiles_writing_style_check", table.writingStyle, WRITING_STYLES),
    oneOf("profiles_letter_font_check", table.letterFont, LETTER_FONTS),
    between("profiles_max_commute_check", table.maxCommuteMinutes, 5, 240),
    between("profiles_search_radius_check", table.searchRadiusKm, 1, 200),
    between("profiles_onboarding_step_check", table.onboardingStep, 1, 5),
    between("profiles_weekly_goal_check", table.weeklyGoal, 1, 20),
    check("profiles_follow_up_days_check", sql`${table.followUpDays} >= 0`),
  ],
);

/** A CV entry. Dates have month precision and are stored as the 1st of the month. */
export const experiences = pgTable(
  "experiences",
  {
    id: id(),
    profileId: ref("profile_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 200 }).notNull(),
    company: varchar("company", { length: 200 }).notNull(),
    location: varchar("location", { length: 200 }).notNull().default(""),
    start: date("start").notNull(),
    // Null: until today.
    end: date("end"),
    description: text("description").notNull().default(""),
  },
  (table) => [index("experiences_profile_idx").on(table.profileId)],
);

/** A CV entry. Without dates, or with only a start, it is ongoing. */
export const educations = pgTable(
  "educations",
  {
    id: id(),
    profileId: ref("profile_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    institution: varchar("institution", { length: 200 }).notNull(),
    degree: varchar("degree", { length: 200 }).notNull().default(""),
    location: varchar("location", { length: 200 }).notNull().default(""),
    start: date("start"),
    end: date("end"),
    description: text("description").notNull().default(""),
  },
  (table) => [index("educations_profile_idx").on(table.profileId)],
);
