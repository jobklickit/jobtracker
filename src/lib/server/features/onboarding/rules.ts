// The onboarding's rules as pure functions: which step
// an account resumes at, where a question leads, and the review draft (saved profile values with the CV's proposals
// where the profile is empty) with its version.
import { createHash } from "node:crypto";
import type { OnboardingCvData } from "../../db/schema/profile.ts";
import { casefold, uniqueTerms } from "../finder/match.ts";
import type { TermGroup } from "../profile/rules.ts";
import { month } from "../profile/cv-rules.ts";

export type Stage = "question" | "cv" | "review" | "finish";
export const STAGES: readonly Stage[] = ["question", "cv", "review", "finish"];
export type Step = 1 | 2 | 3 | 4;

/** The term groups a question step asks for; 3 ("Bereiche") was merged into 2 and is kept for old links. */
export const STEP_GROUPS: Record<Step, readonly TermGroup[]> = {
  1: [],
  2: ["wanted_job_types", "wanted_fields"],
  3: ["wanted_fields"],
  4: ["excluded_keywords"],
};

export const URLS = {
  question: "/onboarding",
  cv: "/onboarding/cv",
  review: "/onboarding/review",
  finish: "/onboarding/finish",
  profile: "/profile",
} as const;

/** `?step=` as given ("1"–"4"), else null. */
export function stepParam(value: string | null | undefined): Step | null {
  return value === "1" || value === "2" || value === "3" || value === "4" ? (Number(value) as Step) : null;
}

/** The question an account continues at: its step, at most 4; 3 resumes at the merged step 2. */
export function resumeStep(onboardingStep: number): Step {
  const step = Math.min(Math.max(onboardingStep, 1), 4) as Step;
  return step === 3 ? 2 : step;
}

/** Where `/onboarding` without `?step=` goes instead of the next question, or null. */
export function resumeUrl(profile: { onboardingStep: number; cvPath: string; onboardingCvData: OnboardingCvData }) {
  const data = profile.onboardingCvData;
  if (profile.onboardingStep === 5) return URLS.profile;
  if (data._questions_done) return URLS.finish;
  if (profile.cvPath && Object.keys(data).some((key) => key !== "_read") && !data._reviewed && !data._step_done)
    return URLS.review;
  if (profile.onboardingStep === 2 && !data._step_done) return URLS.cv;
  return null;
}

/** After a question: the step it saves as reached and the page it leads to. */
export function afterQuestion(step: Step, current: number, action: string): { onboardingStep: number; next: string } {
  const later = action === "later";
  const following = step === 2 ? 4 : step + 1;
  const onboardingStep = Math.max(current, later || step === 4 ? step : following);
  const next = later || step === 4 ? URLS.finish : step === 1 ? URLS.cv : `${URLS.question}?step=${following}`;
  return { onboardingStep, next };
}

/** `next` of the finish cards when it is a path on this site, else Start. */
export function finishTarget(next: unknown): string {
  if (typeof next !== "string" || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/";
  if ([...next].some((char) => char < " " || char === "\u007f")) return "/";
  return next;
}

// ---- The review draft ----

export const TERMS = ["skills", "wanted_job_types", "wanted_fields", "excluded_keywords"] as const;
export const CONTACT = ["email", "phone", "website", "street", "postal_code", "city", "country"] as const;
export type Contact = (typeof CONTACT)[number];

export interface SavedExperience {
  id: number;
  title: string;
  company: string;
  start: string;
  end: string | null;
  location: string;
  description: string;
}
export interface SavedEducation {
  id: number;
  degree: string;
  institution: string;
  start: string | null;
  end: string | null;
  location: string;
  description: string;
}

/** One entry of the draft: a saved row (`entry_id`) or a CV proposal (`source_key`). Dates as "YYYY-MM-DD" or "". */
export type DraftEntry = { entry_id: number | ""; source_key: string } & Record<string, string | number>;

export interface Draft {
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
  wanted_job_types: string[];
  wanted_fields: string[];
  excluded_keywords: string[];
  search_notes: string;
  experience: DraftEntry[];
  education: DraftEntry[];
}

export const EXPERIENCE_KEYS = ["title", "company", "start", "end", "location", "description"] as const;
export const EDUCATION_KEYS = ["degree", "institution", "start", "end", "location", "description"] as const;

/** A stored ISO date or the extraction's "YYYY-MM"/"YYYY" as "YYYY-MM-DD"; anything else "". */
export function entryDate(value: unknown): string {
  const text = String(value ?? "");
  if (text.length === 10) return /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text)) ? text : "";
  return month(text) ?? "";
}

function entryData(
  entry: Record<string, unknown>,
  keys: readonly string[],
  ids: { entry_id: number | ""; source_key: string },
): DraftEntry {
  const values: Record<string, string> = {};
  for (const key of keys)
    values[key] = key === "start" || key === "end" ? entryDate(entry[key]) : String(entry[key] ?? "");
  return { ...ids, ...values };
}

/** The keys two entries are "confidently identical" by, or null when the entry lacks them. */
function identity(entry: DraftEntry, keys: readonly string[]): string | null {
  const value = (key: string) => String(entry[key] ?? "").trim();
  if (keys === EXPERIENCE_KEYS) {
    const parts = ["title", "company", "start"];
    return parts.every((key) => value(key)) ? JSON.stringify(parts.map((key) => casefold(value(key)))) : null;
  }
  const complete = value("degree") && value("institution") && (value("start") || value("end"));
  return complete ? JSON.stringify(["degree", "institution", "start", "end"].map((key) => casefold(value(key)))) : null;
}

/** Saved rows stay editable; CV proposals are appended unless confidently identical to one already listed. */
function reviewEntries(
  saved: readonly Record<string, unknown>[],
  proposals: readonly unknown[],
  keys: readonly string[],
  prefix: string,
): DraftEntry[] {
  const rows = saved.map((row) => entryData(row, keys, { entry_id: Number(row.id), source_key: "" }));
  const seen = new Set(rows.map((row) => identity(row, keys)).filter((key): key is string => key !== null));
  proposals.forEach((proposal, index) => {
    if (typeof proposal !== "object" || proposal === null) return;
    const entry = entryData(proposal as Record<string, unknown>, keys, {
      entry_id: "",
      source_key: `${prefix}:${index}`,
    });
    const key = identity(entry, keys);
    if (key && seen.has(key)) return;
    rows.push(entry);
    if (key) seen.add(key);
  });
  return rows;
}

/** JSON with sorted keys (Python's `json.dumps(sort_keys=True)`), for hashes. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  return JSON.stringify(value ?? null);
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export interface DraftSource {
  firstName: string;
  lastName: string;
  profile: Record<Contact | "searchNotes", string> & {
    skills: string[];
    wantedJobTypes: string[];
    wantedFields: string[];
    excludedKeywords: string[];
    onboardingCvData: OnboardingCvData;
  };
  /** In the model's order: experience newest start first; education open/newest end first. */
  experience: readonly SavedExperience[];
  education: readonly SavedEducation[];
  skillsLimit: number;
}

/**
 * The review's draft: the saved profile, with the CV's proposals only where the profile is empty
 * (names, contact), skills as the union, and proposed entries after the saved ones. Once the draft was reviewed or the
 * import skipped, nothing from the CV is offered.
 */
export function draftFor(source: DraftSource): Draft {
  const { profile } = source;
  const data = profile.onboardingCvData;
  const cv: OnboardingCvData = data._reviewed || data._skip_import ? {} : data;
  const contact = Object.fromEntries(CONTACT.map((key) => [key, profile[key] || String(cv[key] ?? "")])) as Record<
    Contact,
    string
  >;
  const { _read: _ignored, ...hashed } = cv;
  const revision = cv._revision || sha256(stableJson(hashed)).slice(0, 16);
  return {
    first_name: source.firstName || String(cv.first_name ?? ""),
    last_name: source.lastName || String(cv.last_name ?? ""),
    ...contact,
    skills: uniqueTerms([...profile.skills, ...(cv.skills ?? [])]).slice(0, source.skillsLimit),
    wanted_job_types: profile.wantedJobTypes,
    wanted_fields: profile.wantedFields,
    excluded_keywords: profile.excludedKeywords,
    search_notes: profile.searchNotes,
    experience: reviewEntries(
      source.experience as unknown as Record<string, unknown>[],
      cv.experience ?? [],
      EXPERIENCE_KEYS,
      `cv:${revision}:experience`,
    ),
    education: reviewEntries(
      source.education as unknown as Record<string, unknown>[],
      cv.education ?? [],
      EDUCATION_KEYS,
      `cv:${revision}:education`,
    ),
  };
}

/** The draft's hash: a review saved against an older draft is refused as stale. */
export function draftVersion(draft: Draft): string {
  return sha256(stableJson(draft));
}

/** Group values from a form: one entry per term (comma or line separated), each trimmed, duplicates dropped. */
export function linesToTerms(text: string): string[] {
  return uniqueTerms(text.replaceAll(",", "\n").split("\n"));
}
