// The profile page's reads
// and the public API's profile. Owner scoping: everything is
// read through the signed-in user's id.
import { and, asc, count, desc, eq, isNotNull, ne, sql } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import type { Db } from "../../db/client.ts";
import {
  educations,
  experiences,
  jobAnalysis,
  jobs,
  profiles,
  suggestions,
  users,
  type CvRead,
} from "../../db/schema/index.ts";
import type { Tx } from "../../idempotency.ts";
import { aiStatus } from "../../ai/client.ts";
import { askedSkills, jobsWithFit } from "../analysis/asked.ts";
import { materialOf } from "../analysis/material.ts";
import { env } from "../../env.ts";
import { mentionedTerms, plainText } from "../finder/match.ts";
import { runSearch } from "../finder/search.ts";
import { cvInfo } from "./cv.ts";
import {
  completeness,
  conflicts,
  duplicateSkills,
  groupSkills,
  interestSuggestions,
  learnedState,
  learnedTerms,
  MIN_DISMISSED,
  normalized,
  termOptions,
  wishFilters,
  type Completeness,
  type GroupedSkills,
  type InterestSuggestion,
  type WishSearch,
} from "./rules.ts";

type Row = typeof profiles.$inferSelect;

/** A profile with the column defaults, for a user whose row does not exist yet (created on the first write). */
export function defaultProfile(userId: number): Row {
  return {
    id: 0,
    userId,
    email: "",
    phone: "",
    street: "",
    postalCode: "",
    city: "",
    country: "",
    website: "",
    skills: [],
    skillMeta: {},
    wantedJobTypes: [],
    wantedFields: [],
    excludedKeywords: [],
    searchNotes: "",
    maxCommuteMinutes: null,
    commuteMode: "",
    workModePreference: "",
    searchRadiusKm: null,
    learnedExclusions: { terms: [], rejected: [], from: 0 },
    weeklyEmail: false,
    weeklyEmailWeek: "",
    dailyEmail: false,
    dailyEmailDay: null,
    followUpDays: 14,
    detailedSteps: true,
    onboardingCvData: {},
    interestMap: { suggestions: [], dismissed: [] },
    onboardingStep: 5,
    listingFilterMode: "mute",
    cvPath: "",
    lat: null,
    lon: null,
    geocodedFor: "",
    writingStyle: "sachlich",
    writingNotes: "",
    letterFont: "Liberation Sans",
    aiParsing: true,
    aiMatching: true,
    weeklyGoal: 3,
    finderSearch: {},
  };
}

/** The user's profile row, or the defaults. */
export async function profileRow(db: Db | Tx, userId: number): Promise<Row> {
  const [row] = await db.select().from(profiles).where(eq(profiles.userId, userId));
  return row ?? defaultProfile(userId);
}

// ---- AI runs ----

/**
 * An AI action started by a click (Bereiche vorschlagen, Daraus lernen) runs as a task; its state is kept next to
 * what it writes (interest_map.run, learned_exclusions.run), so the page can show it running, its notice once it is
 * done, or why it failed.
 */
export interface AiRun {
  status: "idle" | "pending" | "done" | "failed";
  /** The notice of a finished run, the user-readable reason of a failed one. */
  message: string;
  /** When the run was started (ISO), to tell one run from the next. */
  at: string;
}

/** A pending run older than this is taken for lost (a worker restart); the button works again. */
export const RUN_TIMEOUT_MS = 10 * 60 * 1000;

export function runOf(holder: unknown, now = new Date()): AiRun {
  const raw = holder && typeof holder === "object" ? (holder as { run?: unknown }).run : undefined;
  const idle: AiRun = { status: "idle", message: "", at: "" };
  if (!raw || typeof raw !== "object") return idle;
  const { status, message, at } = raw as Record<string, unknown>;
  if (!["pending", "done", "failed"].includes(status as string) || typeof at !== "string") return idle;
  if (status === "pending" && now.getTime() - Date.parse(at) > RUN_TIMEOUT_MS) return idle;
  return { status: status as AiRun["status"], message: typeof message === "string" ? message : "", at };
}

// ---- The applicant's material ----

const collapse = (text: string) => text.split(/\s+/).filter(Boolean).join(" ");
/** "2024-03-01" → "03/2024". */
const monthYear = (day: string) => `${day.slice(5, 7)}/${day.slice(0, 4)}`;

/** The experience entries, newest first. */
function experienceRows(db: Db | Tx, profileId: number) {
  return db
    .select()
    .from(experiences)
    .where(eq(experiences.profileId, profileId))
    .orderBy(desc(experiences.start), asc(experiences.id));
}

/** The education entries: ongoing first, then by end and start, newest first. */
function educationRows(db: Db | Tx, profileId: number) {
  return db
    .select()
    .from(educations)
    .where(eq(educations.profileId, profileId))
    .orderBy(sql`${educations.end} desc nulls first`, sql`${educations.start} desc nulls last`, asc(educations.id));
}

/**
 * Old `profile_entries`: the applicant's own material as labelled plain-text blocks, without the CV (what an AI
 * reads of the profile: Bereiche vorschlagen, the fit check, the finder).
 */
export async function profileEntries(db: Db | Tx, userId: number): Promise<Record<string, string>> {
  const profile = await profileRow(db, userId);
  const blocks: Record<string, string> = {};
  if (profile.skills.length) blocks.skills = profile.skills.join(", ");
  if (profile.id) {
    for (const e of await experienceRows(db, profile.id)) {
      const until = e.end ? monthYear(e.end) : "heute";
      blocks[`experience-${e.id}`] =
        `${e.title}, ${e.company} (${monthYear(e.start)} bis ${until}): ${e.description}`.trim();
    }
    for (const e of await educationRows(db, profile.id))
      blocks[`education-${e.id}`] = `${e.degree}, ${e.institution}: ${e.description}`.replace(/^[ ,:]+|[ ,:]+$/g, "");
  }
  return Object.fromEntries(Object.entries(blocks).map(([label, text]) => [label, collapse(text)]));
}

/** How many suggestions the user dismissed under Entdecken (what "Daraus lernen" learns from). */
export async function dismissedCount(db: Db | Tx, userId: number): Promise<number> {
  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(suggestions)
    .where(and(eq(suggestions.ownerId, userId), isNotNull(suggestions.dismissedAt)));
  return total;
}

// ---- Jobs that mention a term ----

/**
 * Old `interests.matches`: per term, the ids of the user's saved jobs whose title or ad text mentions it (as on the
 * job page), and how many saved jobs there are. Start's `?interesse=` filter uses the same rule.
 */
export async function jobsMentioning(
  ctx: Ctx,
  terms: readonly string[],
): Promise<{ found: Map<string, Set<number>>; total: number }> {
  const rows = await ctx.db
    .select({ id: jobs.id, title: jobs.title, description: jobAnalysis.description })
    .from(jobs)
    .leftJoin(jobAnalysis, eq(jobAnalysis.jobId, jobs.id))
    .where(eq(jobs.ownerId, ctx.user.id));
  return mentionsIn(rows, terms);
}

/** `jobsMentioning` over the user's jobs already read. */
function mentionsIn(
  rows: { id: number; title: string; description: string | null }[],
  terms: readonly string[],
): { found: Map<string, Set<number>>; total: number } {
  const found = new Map<string, Set<number>>(terms.map((term) => [term, new Set()]));
  if (terms.length) {
    for (const row of rows) {
      const text = `${row.title} ${plainText(row.description ?? "")}`;
      for (const term of mentionedTerms(terms, text)) found.get(term)!.add(row.id);
    }
  }
  return { found, total: rows.length };
}

// ---- The page ----

export interface Details {
  firstName: string;
  lastName: string;
  /** The contact e-mail for applications; may differ from the login. */
  email: string;
  phone: string;
  website: string;
  street: string;
  postalCode: string;
  city: string;
  country: string;
}

export interface ExperienceEntry {
  id: number;
  title: string;
  company: string;
  location: string;
  /** "YYYY-MM". */
  start: string;
  /** "YYYY-MM" or "" (until today). */
  end: string;
  description: string;
}

export interface EducationEntry {
  id: number;
  degree: string;
  institution: string;
  location: string;
  start: string;
  end: string;
  description: string;
}

export interface SearchWishes {
  wantedJobTypes: { options: string[]; selected: string[] };
  wantedFields: { options: string[]; selected: string[] };
  /** The user's own exclusions ("Von dir"); the learned ones are in `learned`. */
  excludedKeywords: string[];
  learned: { terms: string[]; from: number; dismissed: number; canLearn: boolean; run: AiRun };
  searchNotes: string;
  maxCommuteMinutes: number | null;
  commuteMode: string;
  workModePreference: string;
  searchRadiusKm: number | null;
  /** "PLZ Ort" of the home, the start of commutes. */
  home: string;
  city: string;
  /** Terms both sought and excluded. */
  conflicts: string[];
}

export interface ProfilePage {
  details: Details;
  loginEmail: string;
  skills: string[];
  skillGroups: GroupedSkills[];
  duplicates: string[][];
  /** "Oft gefragt, fehlt im Profil": skills the open applications ask for that the profile lacks. */
  askedSkills: { name: string; count: number }[];
  completeness: Completeness;
  experience: ExperienceEntry[];
  education: EducationEntry[];
  /** The entry `?edit=` / `?edit_education=` opens, if it is the user's. */
  editing: { experience: number | null; education: number | null };
  /** The uploaded CV: its file name, the file's modification day ("YYYY-MM-DD", "" if unknown) and the last
   *  "Neu auslesen" (cv-read.ts), if it was for this file. */
  cv: { name: string; updated: string; read: CvRead | null };
  search: SearchWishes;
  /** Fields to add as interests, each with how many saved jobs mention it. */
  suggestions: (InterestSuggestion & { count: number })[];
  savedJobCount: number;
  /** The last "Bereiche vorschlagen". */
  discover: AiRun;
  canUseAi: boolean;
  activeTab: "applicant" | "preferences";
}

const asMonth = (day: string | null) => (day ? day.slice(0, 7) : "");

const berlinDay = (moment: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(moment);

const entryParam = (value: string | null) => (value && /^\d{1,15}$/.test(value) ? Number(value) : null);

/**
 * The profile page. `edit` / `editEducation`: the `?edit=` / `?edit_education=` parameters (an entry id); `tab`:
 * `?bereich=suche` opens the Suchwünsche.
 */
export async function profilePage(
  ctx: Ctx,
  input: { edit?: string | null; editEducation?: string | null; tab?: string | null } = {},
): Promise<ProfilePage> {
  const userId = ctx.user.id;
  const [profile, [user], dismissed, ai, ownJobs] = await Promise.all([
    profileRow(ctx.db, userId),
    ctx.db
      .select({ firstName: users.firstName, lastName: users.lastName, email: users.email })
      .from(users)
      .where(eq(users.id, userId)),
    dismissedCount(ctx.db, userId),
    aiStatus(ctx),
    jobsWithFit(ctx),
  ]);
  const [experienceList, educationList, cv] = await Promise.all([
    profile.id ? experienceRows(ctx.db, profile.id) : [],
    profile.id ? educationRows(ctx.db, profile.id) : [],
    cvInfo(profile),
  ]);
  const suggested = interestSuggestions(profile.interestMap, profile);
  const owner = await materialOf(profile, experienceList, educationList, { withCv: false });
  const mentions = mentionsIn(
    ownJobs,
    suggested.map((s) => s.term),
  );

  const learned = learnedTerms(profile.learnedExclusions, profile.excludedKeywords);
  const learnedKeys = new Set(learned.map(normalized));
  const editExperience = entryParam(input.edit ?? null);
  const editEducation = entryParam(input.editEducation ?? null);
  const firstName = user?.firstName ?? "";
  const lastName = user?.lastName ?? "";

  return {
    details: {
      firstName,
      lastName,
      email: profile.email,
      phone: profile.phone,
      website: profile.website,
      street: profile.street,
      postalCode: profile.postalCode,
      city: profile.city,
      country: profile.country,
    },
    loginEmail: user?.email ?? ctx.user.email,
    skills: profile.skills,
    skillGroups: groupSkills(profile.skills, profile.skillMeta),
    duplicates: duplicateSkills(profile.skills),
    askedSkills: askedSkills(ownJobs, owner).map(({ name, count }) => ({ name, count })),
    completeness: completeness({
      hasCv: Boolean(profile.cvPath),
      postalCode: profile.postalCode,
      city: profile.city,
      skills: profile.skills,
      hasExperience: experienceList.length > 0,
      firstName,
      lastName,
      hasEducation: educationList.length > 0,
      phone: profile.phone,
      website: profile.website,
      wantedJobTypes: profile.wantedJobTypes,
      wantedFields: profile.wantedFields,
    }),
    experience: experienceList.map((e) => ({
      id: e.id,
      title: e.title,
      company: e.company,
      location: e.location,
      start: asMonth(e.start),
      end: asMonth(e.end),
      description: e.description,
    })),
    education: educationList.map((e) => ({
      id: e.id,
      degree: e.degree,
      institution: e.institution,
      location: e.location,
      start: asMonth(e.start),
      end: asMonth(e.end),
      description: e.description,
    })),
    editing: {
      experience: experienceList.some((e) => e.id === editExperience) ? editExperience : null,
      education: educationList.some((e) => e.id === editEducation) ? editEducation : null,
    },
    cv: {
      name: cv.name,
      updated: cv.updated ? berlinDay(cv.updated) : "",
      read: cv.read?.mode === "import" ? cv.read : null,
    },
    search: {
      wantedJobTypes: {
        options: termOptions("wanted_job_types", profile.wantedJobTypes),
        selected: profile.wantedJobTypes,
      },
      wantedFields: { options: termOptions("wanted_fields", profile.wantedFields), selected: profile.wantedFields },
      excludedKeywords: profile.excludedKeywords.filter((term) => !learnedKeys.has(normalized(term))),
      learned: {
        terms: learned,
        from: learnedState(profile.learnedExclusions).from,
        dismissed,
        canLearn: dismissed >= MIN_DISMISSED,
        run: runOf(profile.learnedExclusions),
      },
      searchNotes: profile.searchNotes,
      maxCommuteMinutes: profile.maxCommuteMinutes,
      commuteMode: profile.commuteMode,
      workModePreference: profile.workModePreference,
      searchRadiusKm: profile.searchRadiusKm,
      home: [profile.postalCode, profile.city].filter(Boolean).join(" "),
      city: profile.city,
      conflicts: conflicts([...profile.wantedJobTypes, ...profile.wantedFields], profile.excludedKeywords),
    },
    suggestions: suggested.map((s) => ({ ...s, count: mentions.found.get(s.term)?.size ?? 0 })),
    savedJobCount: mentions.total,
    discover: runOf(profile.interestMap),
    canUseAi: ai.available,
    activeTab: input.tab === "suche" ? "preferences" : "applicant",
  };
}

// ---- Search count ----

/** The finder's query string of the saved wishes. */
export async function savedWishFilters(ctx: Ctx): Promise<string> {
  const profile = await profileRow(ctx.db, ctx.user.id);
  return wishFilters({
    fields: profile.wantedFields,
    jobTypes: profile.wantedJobTypes,
    city: profile.city,
    radiusKm: profile.searchRadiusKm,
    remote: profile.workModePreference === "remote",
    excluded: profile.excludedKeywords,
  });
}

const draftTerms = (values: readonly string[]) =>
  values
    .filter((v) => v.trim())
    .map((v) => [...v].slice(0, 80).join(""))
    .slice(0, 100);

/**
 * "ca. N passende Stellen": how many jobs in the job database fit the wishes, from
 * the Suchwünsche draft or, without parameters, the saved wishes. No AI, nothing stored. `count` is null when the job
 * database cannot tell (no key, down, or it had to drop the place: a country-wide number would mislead). `filters`:
 * the same search for "Vorschläge holen".
 */
export async function searchCount(
  ctx: Ctx,
  params: URLSearchParams,
): Promise<{ count: number | null; filters: string }> {
  let filters: string;
  if (![...params.keys()].length) filters = await savedWishFilters(ctx);
  else {
    const radius = params.get("radius_km") ?? "";
    const draft: WishSearch = {
      fields: draftTerms(params.getAll("fields")),
      jobTypes: draftTerms(params.getAll("types")),
      city: [...(params.get("city") ?? (await profileRow(ctx.db, ctx.user.id)).city)].slice(0, 100).join(""),
      radiusKm: /^\d+$/.test(radius) && +radius > 0 && +radius <= 200 ? +radius : null,
      remote: params.get("remote") === "1",
      excluded: draftTerms(params.getAll("excluded")),
    };
    filters = wishFilters(draft);
  }
  if (!env.jobdataApiKey) return { count: null, filters };
  try {
    const result = await runSearch(ctx, { filters, store: false });
    return { count: result.refused ? null : result.matches, filters };
  } catch (error) {
    console.warn("Match count failed", error);
    return { count: null, filters };
  }
}

// ---- The public API's profile ----

/** `GET /api/v1/profile`'s answer, key for key: dates ISO or null, lists in model order. */
export interface ApiProfile {
  first_name: string;
  last_name: string;
  full_name: string;
  email: string;
  phone: string;
  website: string;
  street: string;
  postal_code: string;
  city: string;
  country: string;
  has_cv: boolean;
  education: {
    institution: string;
    degree: string;
    location: string;
    start: string | null;
    end: string | null;
    description: string;
  }[];
  experience: {
    title: string;
    company: string;
    location: string;
    start: string | null;
    end: string | null;
    description: string;
  }[];
}

export async function apiProfile(ctx: Ctx): Promise<ApiProfile> {
  const profile = await profileRow(ctx.db, ctx.user.id);
  const [user] = await ctx.db
    .select({ firstName: users.firstName, lastName: users.lastName })
    .from(users)
    .where(eq(users.id, ctx.user.id));
  const [experienceList, educationList] = profile.id
    ? await Promise.all([experienceRows(ctx.db, profile.id), educationRows(ctx.db, profile.id)])
    : [[], []];
  const firstName = user?.firstName ?? "";
  const lastName = user?.lastName ?? "";
  return {
    first_name: firstName,
    last_name: lastName,
    full_name: `${firstName} ${lastName}`.trim(),
    email: profile.email,
    phone: profile.phone,
    website: profile.website,
    street: profile.street,
    postal_code: profile.postalCode,
    city: profile.city,
    country: profile.country,
    has_cv: Boolean(profile.cvPath),
    education: educationList.map((e) => ({
      institution: e.institution,
      degree: e.degree,
      location: e.location,
      start: e.start,
      end: e.end,
      description: e.description,
    })),
    experience: experienceList.map((e) => ({
      title: e.title,
      company: e.company,
      location: e.location,
      start: e.start,
      end: e.end,
      description: e.description,
    })),
  };
}

/** Titles of the user's saved jobs, most recently changed first (the AI's "saved-jobs" material). */
export async function savedJobTitles(db: Db | Tx, userId: number, limit = 30): Promise<string[]> {
  const rows = await db
    .select({ title: jobs.title })
    .from(jobs)
    .where(and(eq(jobs.ownerId, userId), ne(jobs.title, "")))
    .orderBy(desc(jobs.updatedAt), desc(jobs.id))
    .limit(limit);
  return rows.map((row) => row.title);
}
