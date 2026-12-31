// Fast, explainable previews of the listings on a page the extension scans: profile
// skills named, exclusions in the title, search wishes, and how much the title looks like what the user voted on or
// saved. Pure functions; no fetching, AI or persistence.
import { found } from "../analysis/highlight.ts";
import { matchPreferences, type PreferenceHit } from "../analysis/rules.ts";
import { normalized, uniqueTerms } from "../finder/match.ts";

// Only title words drive feedback similarity; boilerplate descriptions must not teach preferences.
const STOP_WORDS = new Set(
  `the and for with you your our are job jobs role hiring join work working
    full part time remote hybrid senior junior manager specialist head lead of in at to a an
    der die das den dem des ein eine einen einer und oder für mit bei als zum zur von im am
    wir du sie ihr unser unsere suchen gesucht stelle stellen stellenangebot vollzeit teilzeit
    divers all genders gender m f d w gn h x gmbh ag ltd inc wmd mwd`.split(/\s+/),
);

// Python's `[^\W\d_][\w+#.-]*`: a letter, then letters, digits, `_`, `+`, `#`, `.` or `-`.
const TERM = /[\p{L}\p{Nl}\p{No}][\p{L}\p{N}_+#.-]*/gu;

/** The informative words of a title. */
export function titleTerms(title: string): Set<string> {
  return new Set(
    [...normalized(title).matchAll(TERM)].map((m) => m[0]).filter((w) => [...w].length > 2 && !STOP_WORDS.has(w)),
  );
}

/** A vote, or a saved job counted as liked: (canonical URL, title, vote). */
export type Feedback = readonly [url: string, title: string, vote: number];

export interface PreviewProfile {
  skills: string[];
  excludedKeywords: string[];
  wantedJobTypes: string[];
  wantedFields: string[];
}

export interface PreviewPreference {
  kind: "Stellenart" | "Bereich";
  term: string;
  evidence?: string;
}

export interface Preview {
  interest: "high" | "maybe" | "none" | "excluded";
  matched_skills: string[];
  unmentioned_skills: string[];
  skill_count: number;
  excluded_keywords: string[];
  matched_preferences: PreviewPreference[];
  unmentioned_preferences: PreviewPreference[];
  feedback: {
    positive: number;
    negative: number;
    examples: { title: string; vote: number; shared_terms: string[] }[];
  };
}

const KINDS = { jobType: "Stellenart", field: "Bereich" } as const;
const labelled = (hit: PreferenceHit): PreviewPreference => ({ ...hit, kind: KINDS[hit.kind] });

/** One listing `{url (canonical), title, text}` against the profile and the feedback. */
export function preview(
  listing: { url: string; title: string; text: string },
  profile: PreviewProfile,
  feedback: readonly Feedback[],
): Preview {
  const text = `${listing.title} ${listing.text}`.split(/\s+/).filter(Boolean).join(" ");
  const skills = uniqueTerms(profile.skills.filter((skill) => typeof skill === "string"));
  const matched = found(text, skills);
  // Titles only: full ad text mentions almost every term somewhere ("keine Zeitarbeit").
  const title = normalized(listing.title);
  const byTitle = profile.excludedKeywords.filter((word) => title.includes(normalized(word)));
  const wishes = matchPreferences(profile, { title: listing.title, description: listing.text, employmentType: "" });
  const excluded = uniqueTerms([...byTitle, ...wishes.excluded]);
  const current = titleTerms(listing.title);
  const related: Preview["feedback"]["examples"] = [];
  for (const [url, other, vote] of feedback) {
    if (url === listing.url) continue;
    const terms = titleTerms(other);
    const shared = [...current].filter((term) => terms.has(term));
    const union = new Set([...current, ...terms]).size;
    // At least one third of the combined informative title words.
    if (shared.length && shared.length / union >= 1 / 3)
      related.push({ title: other, vote, shared_terms: shared.sort() });
  }
  const positive = related.filter((item) => item.vote === 1).length;
  const negative = related.length - positive;
  // Transparent, not a score: interesting when a skill is named or it looks more like what was liked or saved.
  const wanted = new Set([...wishes.matched, ...wishes.unmentioned].map((item) => item.kind));
  const hit = new Set(wishes.matched.map((item) => item.kind));
  let interest: Preview["interest"];
  if (wanted.size)
    interest = wanted.size === hit.size ? "high" : hit.size || matched.length || positive > negative ? "maybe" : "none";
  else interest = matched.length || positive > negative ? "high" : "none";
  if (excluded.length) interest = "excluded";
  return {
    interest,
    matched_skills: matched,
    unmentioned_skills: skills.filter((skill) => !matched.includes(skill)),
    skill_count: skills.length,
    excluded_keywords: excluded,
    matched_preferences: wishes.matched.map(labelled),
    unmentioned_preferences: wishes.unmentioned.map(labelled),
    feedback: { positive, negative, examples: related.slice(0, 3) },
  };
}
