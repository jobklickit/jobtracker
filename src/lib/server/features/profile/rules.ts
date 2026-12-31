// The profile's rules as pure functions:
// search-wish presets and conflicts, skill groups and levels, duplicate
// skills, the completeness checklist, suggested interests, learned exclusions and the job-database query of the
// wishes. Term matching (`normalized`, `uniqueTerms`, `mentioned`) is shared with the finder (finder/match.ts).
import { excludedTerms, mentioned, normalized, uniqueTerms } from "../finder/match.ts";
import type { InterestMap, LearnedExclusions, SkillMeta } from "../../db/schema/profile.ts";

export { mentioned, normalized, uniqueTerms };

/** Python's `len()`: code points, not UTF-16 units. */
const length = (text: string) => [...text].length;
/** Python's `text[:n]`. */
const cut = (text: string, n: number) => [...text].slice(0, n).join("");
const collapse = (text: string) => text.split(/\s+/).filter(Boolean).join(" ");

// ---- Search wishes ----

export type TermGroup = "wanted_job_types" | "wanted_fields" | "excluded_keywords";

/** The preset options of each term group; the list shown is the user's own terms, then presets not chosen. */
export const PRESETS: Record<TermGroup, readonly string[]> = {
  wanted_job_types: ["Praktikum", "Festanstellung", "Werkstudent", "Ausbildung", "Trainee", "Duales Studium"],
  wanted_fields: [
    "Informatik",
    "Forensik",
    "Marketing",
    "Design",
    "Ingenieurwesen",
    "Finanzen",
    "Personal",
    "Forschung",
  ],
  excluded_keywords: ["Consulting", "Vertrieb", "Zeitarbeit", "Personalvermittlung", "Außendienst"],
};

/** At most this many terms per group, each at most TERM characters. */
export const MAX_TERMS = 100;
export const TERM = 80;
export const TOO_MANY_TERMS = "Höchstens 100 Begriffe mit jeweils 80 Zeichen.";

/** The options of a group: the user's terms first, then the presets they have not chosen. */
export function termOptions(group: TermGroup, current: readonly string[]): string[] {
  return uniqueTerms([...current, ...PRESETS[group]]);
}

/** Old `conflicts`: terms both sought and excluded, in the wanted spelling. */
export function conflicts(wanted: readonly string[], excluded: readonly string[]): string[] {
  const blocked = new Set(excluded.map(normalized));
  return uniqueTerms(wanted.filter((term) => blocked.has(normalized(term))));
}

/** Comma- or newline-separated own terms ("ML, Data Science"). */
export function splitTerms(text: string): string[] {
  return text.replaceAll("\n", ",").split(",");
}

// ---- Skills and their groups ----

export const SKILL_GROUPS = ["programmierung", "methoden", "tools", "sprachen", "weitere"] as const;
export type SkillGroup = (typeof SKILL_GROUPS)[number];
export const SKILL_LEVELS = ["grundlagen", "gut", "sehr_gut"] as const;
export const LANGUAGE_LEVELS = ["a1", "a2", "b1", "b2", "c1", "c2", "muttersprache"] as const;

// prettier-ignore
const LANGUAGES = new Set([
  "deutsch", "englisch", "französisch", "franzoesisch", "spanisch", "italienisch", "portugiesisch", "niederländisch",
  "polnisch", "russisch", "ukrainisch", "türkisch", "arabisch", "chinesisch", "mandarin", "japanisch", "koreanisch",
  "schwedisch", "dänisch", "norwegisch", "finnisch", "griechisch", "tschechisch", "ungarisch", "rumänisch",
  "kroatisch", "serbisch", "persisch", "farsi", "hindi", "hebräisch", "latein", "gebärdensprache",
  "german", "english", "french", "spanish", "italian", "portuguese", "dutch", "polish", "russian", "turkish",
  "arabic", "chinese", "japanese", "korean",
]);
// prettier-ignore
const PROGRAMMING = new Set([
  "python", "java", "javascript", "typescript", "c", "c++", "c#", "go", "golang", "rust", "kotlin", "swift", "php",
  "ruby", "r", "matlab", "scala", "julia", "perl", "bash", "shell", "sql", "html", "css", "dart", "haskell",
  "fortran", "vba", "assembler", "lua", "numpy", "pandas", "scipy", "pytorch", "tensorflow", "keras",
  "scikit-learn", "sklearn", "react", "vue", "angular", "svelte", "django", "flask", "fastapi", "spring", "node.js",
  "nodejs", ".net", "qt", "opencv", "labview", "solidity", "graphql", "latex",
]);
// prettier-ignore
const TOOLS = new Set([
  "git", "github", "gitlab", "linux", "windows", "macos", "docker", "kubernetes", "jira", "confluence", "excel",
  "word", "powerpoint", "outlook", "ms office", "microsoft office", "office", "sap", "salesforce", "tableau",
  "power bi", "figma", "photoshop", "illustrator", "indesign", "visual studio", "vs code", "vscode", "intellij",
  "eclipse", "jupyter", "aws", "azure", "gcp", "google cloud", "notion", "slack", "trello", "miro", "autocad",
  "solidworks", "catia", "spss", "stata", "sas", "datev", "wordpress", "canva", "blender", "unity", "unreal engine",
  "postgresql", "mysql", "mongodb", "sqlite", "oracle", "jenkins", "terraform", "ansible", "hubspot", "zotero",
]);
// prettier-ignore
const METHODS = new Set([
  "projektmanagement", "scrum", "kanban", "agile", "agiles arbeiten", "design thinking", "machine learning",
  "deep learning", "neuronale netze", "neural networks", "statistik", "statistics", "datenanalyse", "data analysis",
  "datenvisualisierung", "data visualization", "requirements engineering", "stakeholder-management",
  "stakeholder management", "qualitätsmanagement", "prozessoptimierung", "lean", "six sigma", "ux research",
  "user research", "usability testing", "a/b testing", "moderation", "change management", "controlling",
  "buchhaltung", "rechnungswesen", "nlp", "computer vision", "bildverarbeitung", "signalverarbeitung", "simulation",
  "versuchsplanung", "qualitative forschung", "quantitative forschung", "literaturrecherche", "tdd", "ci/cd",
]);

/** The keyword map's guess for a skill without a user choice; anything unknown is "weitere". */
export function defaultGroup(skill: string): SkillGroup {
  const base = normalized(skill)
    .replace(/\s*\(.*\)$/u, "")
    .trim(); // "Englisch (C1)" → "englisch"
  const withoutNative = base.endsWith(" muttersprache") ? base.slice(0, -" muttersprache".length).trim() : base;
  if (LANGUAGES.has(base) || LANGUAGES.has(withoutNative)) return "sprachen";
  if (PROGRAMMING.has(base)) return "programmierung";
  if (TOOLS.has(base)) return "tools";
  if (METHODS.has(base)) return "methoden";
  return "weitere";
}

export function levelsFor(group: string): readonly string[] {
  return group === "sprachen" ? LANGUAGE_LEVELS : SKILL_LEVELS;
}

const isGroup = (value: unknown): value is SkillGroup => SKILL_GROUPS.includes(value as SkillGroup);

/** A skill's group and level: the user's choice where it is valid, else the keyword map and no level. */
export function metaFor(meta: SkillMeta, skill: string): { group: SkillGroup; level: string } {
  const raw: unknown = meta && typeof meta === "object" ? meta[normalized(skill)] : undefined;
  const saved = raw && typeof raw === "object" ? (raw as { group?: unknown; level?: unknown }) : {};
  const group = isGroup(saved.group) ? saved.group : defaultGroup(skill);
  const level = typeof saved.level === "string" && levelsFor(group).includes(saved.level) ? saved.level : "";
  return { group, level };
}

export interface GroupedSkills {
  key: SkillGroup;
  items: { name: string; level: string }[];
}

/** The skills by group in the fixed group order, empty groups left out, the profile's order within a group. */
export function groupSkills(skills: readonly string[], meta: SkillMeta): GroupedSkills[] {
  const items = new Map<SkillGroup, GroupedSkills["items"]>(SKILL_GROUPS.map((key) => [key, []]));
  for (const skill of skills) {
    const { group, level } = metaFor(meta, skill);
    items.get(group)!.push({ name: skill, level });
  }
  return SKILL_GROUPS.filter((key) => items.get(key)!.length).map((key) => ({ key, items: items.get(key)! }));
}

export const SKILL_GONE = "Diesen Skill gibt es nicht mehr im Profil.";
export const UNKNOWN_GROUP = "Unbekannte Gruppe.";
export const LEVEL_MISMATCH = "Diese Stufe passt nicht zur Gruppe.";

/** Old `set_meta`: the new skill_meta with the user's group and level; the error message for unknown values. */
export function withMeta(
  skills: readonly string[],
  meta: SkillMeta,
  skill: string,
  group: string,
  level: string,
): SkillMeta | string {
  if (!skills.includes(skill)) return SKILL_GONE;
  if (!isGroup(group)) return UNKNOWN_GROUP;
  if (level && !levelsFor(group).includes(level)) return LEVEL_MISMATCH;
  return pruneMeta(skills, { ...meta, [normalized(skill)]: { group, level } });
}

/** Drops entries of skills no longer in the profile, so the map never outgrows the list. */
export function pruneMeta(skills: readonly string[], meta: SkillMeta): SkillMeta {
  const keep = new Set(skills.map(normalized));
  return Object.fromEntries(Object.entries(meta ?? {}).filter(([key]) => keep.has(key)));
}

// ---- Duplicate skills ----

/** Case, spacing, separators and a trailing "(…)" don't make another skill; "+" and "#" do (C, C++, C#). */
export function skillKey(skill: string): string {
  let text = normalizedCase(skill.normalize("NFKC"));
  text = text.replace(/\s*\([^()]*\)\s*$/u, "") || text;
  return text.replace(/[\s\-_/.,;:]+/gu, " ").trim();
}

/** Python's `casefold()` for the letters that occur in skills. */
const normalizedCase = (text: string) => text.toLowerCase().replaceAll("ß", "ss");

/** Groups (in the profile's order) of skills that mean the same, each with two or more entries. */
export function duplicateSkills(skills: readonly string[]): string[][] {
  const groups = new Map<string, string[]>();
  for (const skill of skills) groups.set(skillKey(skill), [...(groups.get(skillKey(skill)) ?? []), skill]);
  return [...groups.values()].filter((group) => group.length > 1);
}

/** The list with `skill`'s duplicates folded into one entry at the first one's place; the longest spelling stays. */
export function mergeSkills(skills: readonly string[], skill: string): string[] {
  const key = skillKey(skill);
  const group = skills.filter((s) => skillKey(s) === key);
  if (group.length < 2) return [...skills];
  const keep = group.reduce((best, s) => (length(s) > length(best) ? s : best));
  const result: string[] = [];
  let placed = false;
  for (const s of skills) {
    if (skillKey(s) !== key) result.push(s);
    else if (!placed) {
      result.push(keep);
      placed = true;
    }
  }
  return result;
}

// ---- Completeness ----

/** The checklist, highest weight first: the order the page lists the gaps in. The weights add up to 100. */
export const CHECKLIST = [
  ["cv", 20],
  ["address", 15],
  ["skills", 15],
  ["experience", 15],
  ["name", 10],
  ["education", 10],
  ["phone", 5],
  ["website", 5],
  ["wishes", 5],
] as const;
export type GapKey = (typeof CHECKLIST)[number][0] | "duplicates";

export interface CompletenessFacts {
  hasCv: boolean;
  postalCode: string;
  city: string;
  skills: readonly string[];
  hasExperience: boolean;
  firstName: string;
  lastName: string;
  hasEducation: boolean;
  phone: string;
  website: string;
  wantedJobTypes: readonly string[];
  wantedFields: readonly string[];
}

export interface Completeness {
  percent: number;
  /** Missing items in checklist order; `duplicates` (with `count` extra entries) right after the address. */
  gaps: { key: GapKey; count?: number }[];
}

export function completeness(facts: CompletenessFacts): Completeness {
  const done: Record<(typeof CHECKLIST)[number][0], boolean> = {
    cv: facts.hasCv,
    // A city or postal code is enough for commute times; the street is extra.
    address: Boolean(facts.postalCode || facts.city),
    skills: facts.skills.length > 0,
    experience: facts.hasExperience,
    name: Boolean(facts.firstName && facts.lastName),
    education: facts.hasEducation,
    phone: Boolean(facts.phone),
    website: Boolean(facts.website),
    wishes: facts.wantedJobTypes.length > 0 || facts.wantedFields.length > 0,
  };
  const gaps: Completeness["gaps"] = CHECKLIST.filter(([key]) => !done[key]).map(([key]) => ({ key }));
  const extra = duplicateSkills(facts.skills).reduce((sum, group) => sum + group.length - 1, 0);
  if (extra) {
    const at = gaps.findIndex((gap) => gap.key === "address");
    gaps.splice(at + 1, 0, { key: "duplicates", count: extra });
  }
  return { percent: CHECKLIST.reduce((sum, [key, weight]) => sum + (done[key] ? weight : 0), 0), gaps };
}

// ---- Suggested interests ----

export interface InterestSuggestion {
  term: string;
  near: string[];
  reason: string;
  examples: string[];
}

export const MAX_SUGGESTIONS = 24;
export const MAX_DISMISSED = 50;

// Common skills, the field they point to and what the field looks like as a job. A short hand-kept list, not a
// taxonomy; the AI covers everything else.
// prettier-ignore
const SKILL_FIELDS: [string, string[], string[]][] = [
  ["Softwareentwicklung", [
    "Python", "Java", "JavaScript", "TypeScript", "C", "C++", "C#", "Go", "Rust", "Kotlin", "Swift", "PHP", "Ruby",
    "React", "Angular", "Vue", "Django", "Spring", "Node.js", "Git", "Docker", "Kubernetes", "Linux", "HTML", "CSS",
  ], ["Backend-Entwickler", "Frontend-Entwickler", "DevOps Engineer"]],
  ["Data Science", [
    "Python", "SQL", "R", "pandas", "NumPy", "Jupyter", "Machine Learning", "Statistik", "Tableau", "Power BI",
    "TensorFlow", "PyTorch", "Data Analysis", "Datenanalyse",
  ], ["Data Analyst", "Data Scientist", "BI-Entwickler"]],
  ["IT-Sicherheit", ["IT-Sicherheit", "Security", "Pentesting", "Forensik", "SIEM", "Netzwerktechnik"],
    ["Security Analyst", "Penetration Tester", "SOC-Analyst"]],
  ["Design", ["Figma", "Photoshop", "Illustrator", "InDesign", "Sketch", "UX", "UI", "Adobe Creative Cloud"],
    ["UX/UI Designer", "Grafikdesigner", "Product Designer"]],
  ["Marketing", ["SEO", "Social Media", "Google Ads", "Content Marketing", "Canva", "Online-Marketing"],
    ["Online-Marketing-Manager", "Social Media Manager", "SEO-Spezialist"]],
  ["Finanzen", ["Buchhaltung", "DATEV", "Controlling", "Bilanzierung", "SAP FI"],
    ["Controller", "Finanzbuchhalter", "Financial Analyst"]],
  ["Ingenieurwesen", ["CAD", "SolidWorks", "AutoCAD", "MATLAB", "Simulink", "CATIA"],
    ["Konstrukteur", "Entwicklungsingenieur", "Simulationsingenieur"]],
  ["Projektmanagement", ["Projektmanagement", "Scrum", "Jira", "Agile", "Kanban"],
    ["Projektmanager", "Scrum Master", "Product Owner"]],
];

/** The fields the skills point to, most skills first; `exclude`: fields the user already has. No reason: the hover
 *  shows what the field looks like as a job. */
export function fieldsFromSkills(skills: readonly string[], exclude: readonly string[] = []): InterestSuggestion[] {
  const taken = new Set(exclude.map(normalized));
  const found: InterestSuggestion[] = [];
  for (const [field, keywords, examples] of SKILL_FIELDS) {
    // Short ones ("R", "C", "Go") only as the whole skill: "R&D" is not R.
    const near = skills.filter((s) =>
      keywords.some((k) => normalized(s) === normalized(k) || (length(k) > 2 && mentioned(k, s))),
    );
    if (near.length && !taken.has(normalized(field))) found.push({ term: field, near, reason: "", examples });
  }
  return found.sort((a, b) => b.near.length - a.near.length);
}

const strings = (values: unknown): string[] =>
  Array.isArray(values) ? values.filter((v): v is string => typeof v === "string") : [];

/** A stored or AI suggestion, bounded; null for anything without a term. The JSON is read defensively. */
export function cleanSuggestion(item: unknown): InterestSuggestion | null {
  if (!item || typeof item !== "object") return null;
  const raw = item as Record<string, unknown>;
  if (typeof raw.term !== "string" || !raw.term.trim()) return null;
  return {
    term: cut(collapse(raw.term), 80),
    near: strings(raw.near).slice(0, 8),
    reason: cut(raw.reason ? String(raw.reason) : "", 300),
    examples: strings(raw.examples).slice(0, 3),
  };
}

const mapOf = (map: unknown): Partial<InterestMap> => (map && typeof map === "object" ? (map as InterestMap) : {});
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const savedSuggestions = (map: unknown) =>
  listOf(mapOf(map).suggestions)
    .map(cleanSuggestion)
    .filter((s): s is InterestSuggestion => s !== null);

export function dismissedTerms(map: unknown): string[] {
  return strings(mapOf(map).dismissed);
}

/** Saved AI suggestions, then the fields the skills point to; minus the interests and what the user hid. */
export function interestSuggestions(
  map: unknown,
  profile: { skills: readonly string[]; wantedFields: readonly string[] },
): InterestSuggestion[] {
  const hidden = new Set([...profile.wantedFields, ...dismissedTerms(map)].map(normalized));
  const result: InterestSuggestion[] = [];
  for (const s of [...savedSuggestions(map), ...fieldsFromSkills(profile.skills, profile.wantedFields)]) {
    if (hidden.has(normalized(s.term))) continue;
    hidden.add(normalized(s.term));
    result.push(s);
  }
  return result;
}

/** New AI suggestions go first; their `near` only names the user's own interests and skills. */
export function keepSuggestions(
  map: unknown,
  found: readonly unknown[],
  profile: { skills: readonly string[]; wantedFields: readonly string[] },
): InterestMap {
  const known = new Map([...profile.skills, ...profile.wantedFields].map((t) => [normalized(t), t]));
  const cleaned = found
    .map(cleanSuggestion)
    .filter((s): s is InterestSuggestion => s !== null)
    .map((s) => ({
      ...s,
      near: uniqueTerms(s.near.filter((n) => known.has(normalized(n))).map((n) => known.get(normalized(n))!)),
    }));
  return {
    ...mapOf(map),
    suggestions: [...cleaned, ...savedSuggestions(map)].slice(0, MAX_SUGGESTIONS),
    dismissed: dismissedTerms(map),
  } as InterestMap;
}

/** × on a suggestion: hidden for good. */
export function dismissSuggestion(map: unknown, term: string): InterestMap {
  return {
    ...mapOf(map),
    suggestions: savedSuggestions(map).filter((s) => normalized(s.term) !== normalized(term)),
    dismissed: uniqueTerms([term, ...dismissedTerms(map)]).slice(0, MAX_DISMISSED),
  } as InterestMap;
}

// ---- Learned exclusions ----

export const MIN_DISMISSED = 3;
export const DISMISSED_FOR_AI = 60;
export const MAX_EXCLUDED = 100;
export const LEARN_NEEDS_MORE = `Verwirf erst mindestens ${MIN_DISMISSED} Vorschläge unter „Jobs“, dann lässt sich daraus lernen.`;

/** The stored state, read defensively. */
export function learnedState(data: unknown): LearnedExclusions {
  const raw = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  return {
    terms: strings(raw.terms),
    rejected: strings(raw.rejected),
    from: Number.isInteger(raw.from) ? (raw.from as number) : 0,
  };
}

/** The learned terms that still apply: the extension can overwrite excluded_keywords, so only those still in it. */
export function learnedTerms(data: unknown, excluded: readonly string[]): string[] {
  const keys = new Set(excluded.map(normalized));
  return learnedState(data).terms.filter((t) => keys.has(normalized(t)));
}

/** The AI's answer applied: accepted terms join the exclusions (cap 100) and are remembered as learned. */
export function acceptLearned(
  data: unknown,
  found: readonly unknown[],
  profile: { excludedKeywords: readonly string[]; wanted: readonly string[] },
  dismissedUsed: number,
): { excludedKeywords: string[]; learned: LearnedExclusions; added: string[] } {
  const state = learnedState(data);
  const blocked = new Set([...profile.excludedKeywords, ...state.rejected].map(normalized));
  let added = uniqueTerms(found.filter((t): t is string => typeof t === "string" && t.trim() !== "")).filter(
    (t) => length(t) <= TERM && !blocked.has(normalized(t)) && !conflicts(profile.wanted, [t]).length,
  );
  added = added.slice(0, Math.max(0, MAX_EXCLUDED - profile.excludedKeywords.length));
  const excludedKeywords = [...profile.excludedKeywords, ...added];
  const learned = {
    ...state,
    terms: uniqueTerms([...learnedTerms(data, excludedKeywords), ...added]),
    from: dismissedUsed,
  };
  return { excludedKeywords, learned, added };
}

/** × on a learned term: it stops applying and is never proposed again (the last 200 rejected are kept). */
export function rejectLearned(
  data: unknown,
  excluded: readonly string[],
  term: string,
): { excludedKeywords: string[]; learned: LearnedExclusions } {
  const key = normalized(term);
  const state = learnedState(data);
  return {
    excludedKeywords: excluded.filter((t) => normalized(t) !== key),
    learned: {
      ...state,
      terms: state.terms.filter((t) => normalized(t) !== key),
      rejected: uniqueTerms([...state.rejected, term]).slice(-200),
    },
  };
}

/** The notice after learning. */
export function learnedNotice(added: readonly string[]): string {
  if (!added.length) return "Kein klares Muster in deinen verworfenen Stellen gefunden.";
  return `${added.length} ${added.length === 1 ? "Begriff" : "Begriffe"} gelernt: ${added.join(", ")}`;
}

// ---- The job-database query of the wishes ----

/** Suchwünsche job types → the job database's offer types; others have no counterpart there. */
const OFFER_TYPES: Record<string, string> = {
  festanstellung: "job",
  werkstudent: "werkstudent",
  werkstudium: "werkstudent",
  praktikum: "praktikum",
  ausbildung: "ausbildung",
  "duales studium": "dual",
  trainee: "trainee",
};

export interface WishSearch {
  fields?: readonly string[];
  jobTypes?: readonly string[];
  city?: string;
  radiusKm?: number | null;
  remote?: boolean;
  excluded?: readonly string[];
}

/** The job-database query of the wishes as a query string (the finder's `filters`), without AI: any of the fields
 *  as the text, the job types as offer types, the city with its radius (or remote only), exclusions in titles. */
export function wishFilters({
  fields = [],
  jobTypes = [],
  city = "",
  radiusKm = null,
  remote = false,
  excluded = [],
}: WishSearch): string {
  const query = new URLSearchParams();
  const terms = fields.filter((f) => f.trim()).map(collapse);
  // websearch syntax: "Data Science or Forschung" finds either.
  if (terms.length) query.set("q", cut(terms.join(" or "), 300));
  const offers = [
    ...new Set(jobTypes.filter((t) => normalized(t) in OFFER_TYPES).map((t) => OFFER_TYPES[normalized(t)]!)),
  ].sort();
  for (const offer of offers) query.append("offer_types", offer);
  if (remote) query.append("remote_modes", "remote");
  else if (city.trim()) {
    query.set("location", cut(city.trim(), 100));
    if (radiusKm) query.set("radius_km", String(radiusKm));
  }
  const words = excludedTerms({ excludedKeywords: [...excluded] });
  if (words.length) {
    for (const word of words) query.append("excluded_text", word);
    query.set("text_scope", "title");
  }
  return query.toString();
}
