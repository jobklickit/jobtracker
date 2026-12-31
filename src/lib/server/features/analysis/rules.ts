// Requirements, fit and wishes as pure functions:
// no database, no AI. The page, the Start list's Passung and the ?skill= filter all count
// the same way.
import { SKILL_CATEGORIES, type FitData, type RequirementsData } from "../../db/schema/index.ts";
import { casefold, mentioned, normalized } from "../finder/match.ts";
import { found, plainText } from "./highlight.ts";

// The wording rules are the finder's and the profile's, one copy for all.
export { casefold, mentioned, normalized };

/** A requirement's category; "other" for lists stored without one. */
export type Category = (typeof SKILL_CATEGORIES)[number] | "other";

/** The categories in the order the page lists them (Ausbildung, Erfahrung, …, Sonstiges). */
export const CATEGORY_ORDER: readonly Category[] = [...SKILL_CATEGORIES, "other"];

export type AiVerdict = FitData["items"][string];

export interface Requirement {
  name: string;
  optional: boolean;
  /** Matched by word or "belegt" by the AI. */
  have: boolean;
  /** The user's profile skills the requirement mentions. */
  matched: string[];
  /** The AI's Profil-Abgleich for it, unless "offen" (or the fit is not current). */
  ai: AiVerdict | null;
  /** The AI found it partly ("teilweise"). */
  partial: boolean;
}

export interface RequirementGroup {
  category: Category;
  skills: Requirement[];
  /** Reads as one line and never counts (personal qualities). */
  inline: boolean;
}

export interface FitVerdict {
  level: "good" | "maybe" | "hard";
  total: number;
  have: string[];
  partial: string[];
  missing: string[];
}

/** Every requirement name in the page's order (by category, required before optional): how the AI numbers them. */
export function requirementNames(requirements: RequirementsData | null | undefined): string[] {
  return skillGroups(requirements).flatMap((group) => group.skills.map((skill) => skill.name));
}

/**
 * Required and optional requirements merged into ordered categories. `matched` uses
 * the same word matching as the description's marks; `aiItems` is the current Profil-Abgleich (evidence already
 * checked), or null when it is missing or stale.
 */
export function skillGroups(
  requirements: RequirementsData | null | undefined,
  profileSkills: readonly string[] = [],
  aiItems: FitData["items"] | null = null,
): RequirementGroup[] {
  const groups = new Map<Category, Requirement[]>();
  for (const [list, optional] of [
    [requirements?.required ?? [], false],
    [requirements?.optional ?? [], true],
  ] as const)
    for (const skill of list) {
      if (!skill.name) continue;
      const matched = found(skill.name, profileSkills);
      let ai = aiItems && Object.hasOwn(aiItems, skill.name) ? aiItems[skill.name]! : null;
      if (ai?.status === "offen") ai = null;
      const have = matched.length > 0 || ai?.status === "belegt";
      const category: Category = (SKILL_CATEGORIES as readonly string[]).includes(skill.category)
        ? skill.category
        : "other";
      const entry = { name: skill.name, optional, have, matched, ai, partial: !have && ai !== null };
      groups.set(category, [...(groups.get(category) ?? []), entry]);
    }
  return CATEGORY_ORDER.filter((category) => groups.has(category)).map((category) => ({
    category,
    skills: groups.get(category)!,
    inline: category === "personal",
  }));
}

/**
 * The brief verdict: which required points the profile covers, partly covers or does not
 * show, counted rather than scored. Optional ones and personal qualities are left out. Null without any.
 */
export function fitVerdict(groups: RequirementGroup[]): FitVerdict | null {
  const have: string[] = [];
  const partial: string[] = [];
  const missing: string[] = [];
  for (const group of groups)
    for (const skill of group.skills) {
      if (skill.optional || group.inline) continue;
      (skill.have ? have : skill.partial ? partial : missing).push(skill.name);
    }
  const total = have.length + partial.length + missing.length;
  if (!total) return null;
  const covered = have.length + partial.length / 2;
  const level = !missing.length && partial.length <= 1 ? "good" : covered >= total / 2 ? "maybe" : "hard";
  return { level, total, have, partial, missing };
}

/** `jobs.fit_score`: have / total of the required requirements, null without a verdict. */
export function fitScore(verdict: FitVerdict | null): number | null {
  return verdict ? verdict.have.length / verdict.total : null;
}

// --- Search wishes --------------------------------------------------------------------

export interface Wishes {
  wantedJobTypes: string[];
  wantedFields: string[];
  excludedKeywords: string[];
}

export interface PreferenceHit {
  kind: "jobType" | "field";
  term: string;
  /** The ad's words that show it (the AI's wish check). */
  evidence?: string;
}

export interface PreferenceMatch {
  matched: PreferenceHit[];
  unmentioned: PreferenceHit[];
  /** Exclusions found in the job title. */
  excluded: string[];
  total: number;
}

/** The wishes in the order the AI numbers them: job types, then fields. */
export function wishList(wishes: Pick<Wishes, "wantedJobTypes" | "wantedFields">): string[] {
  return [...wishes.wantedJobTypes, ...wishes.wantedFields];
}

/**
 * The user's wishes found in the ad or not. `aiMatched`: {wish: evidence} from the current AI
 * wish check; without it, keywords: job types against title and employment type (a mention of the company's interns is
 * not the role's type), fields against title and ad text. Exclusions are checked against the title only.
 */
export function matchPreferences(
  wishes: Wishes,
  ad: { title: string; description: string; employmentType: string },
  aiMatched: Record<string, string> | null = null,
): PreferenceMatch {
  const matched: PreferenceHit[] = [];
  const unmentioned: PreferenceHit[] = [];
  for (const [kind, terms, source] of [
    ["jobType", wishes.wantedJobTypes, `${ad.title} ${ad.employmentType}`],
    ["field", wishes.wantedFields, `${ad.title} ${plainText(ad.description)}`],
  ] as const)
    for (const term of terms) {
      const fits = aiMatched ? Object.hasOwn(aiMatched, term) : mentioned(term, source);
      const evidence = aiMatched?.[term] ?? "";
      (fits ? matched : unmentioned).push({ kind, term, ...(evidence ? { evidence } : {}) });
    }
  const excluded = wishes.excludedKeywords.filter((term) => mentioned(term, ad.title));
  return { matched, unmentioned, excluded, total: matched.length + unmentioned.length };
}

/** What the wish check is about: the wishes, normalised and sorted. */
export function wishesKey(wishes: Pick<Wishes, "wantedJobTypes" | "wantedFields">): string {
  return wishList(wishes)
    .sort()
    .map((wish) => normalized(wish))
    .join("|");
}
