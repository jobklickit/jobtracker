// Text matching without AI: search wishes and exclusions, a
// profile's skills in a text and the skill check of a finder suggestion.
// Pure functions; the regexes follow Python's: `\w` is any Unicode letter, digit or `_`.
// The analysis (job page Passung) and the profile use the same `casefold`, `normalized` and `mentioned` from here.

const W = String.raw`[\p{L}\p{N}_]`;

/** Python's `str.casefold()` for the letters that occur here. */
export function casefold(text: string): string {
  return text.toLowerCase().replaceAll("ß", "ss");
}

/** Old `normalized`: NFKC, case-folded, whitespace collapsed. */
export function normalized(text: string): string {
  return casefold(text.normalize("NFKC")).trim().replace(/\s+/g, " ");
}

/** Old `unique_terms`: whitespace collapsed, the first spelling of each normalized term kept. */
export function uniqueTerms(values: Iterable<string>): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const value = raw.split(/\s+/).filter(Boolean).join(" ");
    const key = normalized(value);
    if (key && !seen.has(key)) {
      result.push(value);
      seen.add(key);
    }
  }
  return result;
}

/** Other words for a search wish or exclusion. */
export const PREFERENCE_ALIASES: Record<string, readonly string[]> = {
  praktikum: ["Praktika", "Praktikant", "Praktikantin", "Internship", "Intern"],
  festanstellung: ["Permanent", "Unbefristet"],
  werkstudent: ["Werkstudentin", "Werkstudenten", "Working Student", "Student Assistant"],
  ausbildung: ["Apprenticeship", "Auszubildende", "Auszubildender"],
  trainee: ["Traineeprogramm"],
  "duales studium": ["Dual Study"],
  informatik: ["Computer Science", "Software", "IT"],
  forensik: ["Forensics", "Forensic", "Forensische", "Forensischer"],
  consulting: ["Consultant", "Consultants", "Beratung", "Berater", "Beraterin"],
};

// No `-`: in a `u` regex only syntax characters may be escaped.
const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

const termPatterns = new Map<string, RegExp>();

/** Old `term_pattern`: the term or one of its aliases as a whole word, in normalized text. */
function termPattern(term: string): RegExp {
  let pattern = termPatterns.get(term);
  if (!pattern) {
    const variants = [term, ...(PREFERENCE_ALIASES[normalized(term)] ?? [])];
    pattern = new RegExp(variants.map((v) => `(?<!${W})${escapeRe(normalized(v))}(?!${W})`).join("|"), "u");
    // A long-lived worker sees different free-text terms from every profile.
    if (termPatterns.size >= 512) termPatterns.clear();
    termPatterns.set(term, pattern);
  }
  return pattern;
}

/** Old `mentioned`: literal word or phrase matching; an alias counts as the term. */
export function mentioned(term: string, text: string): boolean {
  return termPattern(term).test(normalized(text));
}

/** Match a batch of interests against one ad without normalizing the entire ad for each term. */
export function mentionedTerms(terms: readonly string[], text: string): string[] {
  if (!terms.length) return [];
  const source = normalized(text);
  return terms.filter((term) => termPattern(term).test(source));
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Python's `html.unescape` for the entities that occur in listings. */
export function unescapeHtml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const escapeHtml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Old `plain_text`: the visible text of an HTML fragment, whitespace collapsed. */
export function plainText(fragment: string): string {
  return unescapeHtml((fragment || "").replace(/<[^<>]*>/g, " "))
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
}

export interface Profile {
  skills: string[];
  wantedJobTypes: string[];
  wantedFields: string[];
  excludedKeywords: string[];
}

/** Old `excluded_terms`: the profile's exclusions with their aliases, then `extra`; the job database takes 10. */
export function excludedTerms(profile: Pick<Profile, "excludedKeywords">, extra: Iterable<string> = []): string[] {
  const terms = profile.excludedKeywords.flatMap((term) => [term, ...(PREFERENCE_ALIASES[normalized(term)] ?? [])]);
  return uniqueTerms([...terms, ...extra]).slice(0, 10);
}

export interface PreferenceMatch {
  matched: { kind: string; term: string }[];
  excluded: string[];
}

/** Old `match_preferences` without AI: wanted job types in the title, wanted fields in title and text; exclusions in
 *  the title only. */
export function matchPreferences(profile: Profile, title: string, text = ""): PreferenceMatch {
  const types = mentionedTerms(profile.wantedJobTypes, title);
  const fields = profile.wantedFields.length ? mentionedTerms(profile.wantedFields, `${title} ${plainText(text)}`) : [];
  return {
    matched: [
      ...types.map((term) => ({ kind: "Stellenart", term })),
      ...fields.map((term) => ({ kind: "Bereich", term })),
    ],
    excluded: mentionedTerms(profile.excludedKeywords, title),
  };
}

// ---- A profile's skills in a text ----

/** Where a skill's qualifier starts: "English (Fluent)", "Englisch – C1", "Python: 5 Jahre", "Deutsch, Muttersprache". */
const QUALIFIER = /\s*(?:\(|\s[-–]\s|:|,).*/u;
const LANGUAGE_ALIASES: Record<string, string> = {
  englisch: "English",
  english: "Englisch",
  deutsch: "German",
  german: "Deutsch",
  französisch: "French",
  french: "Französisch",
  spanisch: "Spanish",
  spanish: "Spanisch",
};

/** The skill as entered, its core without a level or note, and the other language's name for it. */
export function variants(skill: string): string[] {
  const core = skill.replace(QUALIFIER, "").trim();
  const out = [skill, ...(core.length > 1 && core !== skill ? [core] : [])];
  return [...out, ...out.flatMap((v) => (casefold(v) in LANGUAGE_ALIASES ? [LANGUAGE_ALIASES[casefold(v)]!] : []))];
}

const alternation = (words: string[]) => `(?<!${W})(?:${words.map((w) => escapeRe(escapeHtml(w))).join("|")})(?!${W})`;

/** Python's `finditer` over `loose|exact` (alternation order, no overlaps), with `loose` case-insensitive. */
function scan(text: string, loose: RegExp | null, exact: RegExp | null): string[] {
  const out: string[] = [];
  // Let the regexp engine skip unmatched spans. Keep the next match from each
  // pattern until consumed or overlapped. At the same position, loose wins.
  if (loose) loose.lastIndex = 0;
  if (exact) exact.lastIndex = 0;
  let a = loose?.exec(text);
  let b = exact?.exec(text);
  while (a || b) {
    const next = a && (!b || a.index <= b.index) ? a : b!;
    out.push(next[0]);
    const end = next.index + next[0].length;
    if (loose && a && a.index < end) {
      loose.lastIndex = end;
      a = loose.exec(text);
    }
    if (exact && b && b.index < end) {
      exact.lastIndex = end;
      b = exact.exec(text);
    }
  }
  return out;
}

/** Old `found`: the keywords that occur in plain text, in their order. Short ones (up to 2 characters, "R", "Go")
 *  must match their case; longer ones match in any case. */
export function found(text: string, keywords: string[]): string[] {
  return skillMatcher(keywords)(text);
}

function skillMatcher(keywords: string[]) {
  const words = keywords.map((k) => k.trim()).filter(Boolean);
  if (!words.length) return (): string[] => [];
  const source = new Map<string, string>();
  for (const k of words) for (const v of variants(k)) if (!source.has(casefold(v))) source.set(casefold(v), k);
  const ordered = [...new Set(words.flatMap(variants))].sort((a, b) => b.length - a.length);
  const exact = ordered.filter((k) => k.length <= 2);
  const loose = ordered.filter((k) => k.length > 2);
  const insensitive = loose.length ? new RegExp(alternation(loose), "iug") : null;
  const sensitive = exact.length ? new RegExp(alternation(exact), "ug") : null;
  return (text: string) => {
    const hits = new Set<string>();
    for (const match of scan(escapeHtml(text), insensitive, sensitive)) {
      const skill = source.get(casefold(unescapeHtml(match)));
      if (skill) hits.add(skill);
    }
    return words.filter((k) => hits.has(k));
  };
}

// ---- The skill check of a suggestion ----

// prettier-ignore
const PROGRAMMING = [
  "python", "java", "javascript", "typescript", "c", "c++", "c#", "go", "golang", "rust", "kotlin", "swift", "php",
  "ruby", "r", "matlab", "scala", "julia", "perl", "bash", "shell", "sql", "html", "css", "dart", "haskell",
  "fortran", "vba", "assembler", "lua", "numpy", "pandas", "scipy", "pytorch", "tensorflow", "keras",
  "scikit-learn", "sklearn", "react", "vue", "angular", "svelte", "django", "flask", "fastapi", "spring", "node.js",
  "nodejs", ".net", "qt", "opencv", "labview", "solidity", "graphql", "latex",
];
// prettier-ignore
const TOOLS = [
  "git", "github", "gitlab", "linux", "windows", "macos", "docker", "kubernetes", "jira", "confluence", "excel",
  "word", "powerpoint", "outlook", "ms office", "microsoft office", "office", "sap", "salesforce", "tableau",
  "power bi", "figma", "photoshop", "illustrator", "indesign", "visual studio", "vs code", "vscode", "intellij",
  "eclipse", "jupyter", "aws", "azure", "gcp", "google cloud", "notion", "slack", "trello", "miro", "autocad",
  "solidworks", "catia", "spss", "stata", "sas", "datev", "wordpress", "canva", "blender", "unity", "unreal engine",
  "postgresql", "mysql", "mongodb", "sqlite", "oracle", "jenkins", "terraform", "ansible", "hubspot", "zotero",
];
// prettier-ignore
const METHODS = [
  "projektmanagement", "scrum", "kanban", "agile", "agiles arbeiten", "design thinking", "machine learning",
  "deep learning", "neuronale netze", "neural networks", "statistik", "statistics", "datenanalyse", "data analysis",
  "datenvisualisierung", "data visualization", "requirements engineering", "stakeholder-management",
  "stakeholder management", "qualitätsmanagement", "prozessoptimierung", "lean", "six sigma", "ux research",
  "user research", "usability testing", "a/b testing", "moderation", "change management", "controlling",
  "buchhaltung", "rechnungswesen", "nlp", "computer vision", "bildverarbeitung", "signalverarbeitung", "simulation",
  "versuchsplanung", "qualitative forschung", "quantitative forschung", "literaturrecherche", "tdd", "ci/cd",
];
/** Known skill words that are everyday words or too short to find reliably in running text. */
// prettier-ignore
const AMBIGUOUS = new Set([
  "go", "word", "office", "windows", "lean", "unity", "slack", "notion", "canva", "eclipse", "oracle", "outlook",
  "spring", "miro", "agile", "moderation", "simulation", "controlling", "shell", "dart", "julia", "swift", "rust",
  "excel", "sap", "lua", "perl", "qt", "vue", "react", "angular", "trello", "powerpoint", "ms office",
]);
/** Python's `sorted()` of str: by code point. */
const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const VOCABULARY = [...new Set([...PROGRAMMING, ...TOOLS, ...METHODS])]
  .filter((t) => t.length > 2 && !AMBIGUOUS.has(t))
  .sort(byCodePoint);
const VOCABULARY_RE = new RegExp(
  `(?<!${W})(?:${[...VOCABULARY]
    .sort((a, b) => b.length - a.length)
    .map(escapeRe)
    .join("|")})(?!${W})`,
  "gu",
);

/** "Englisch (C1)" → "englisch": the level isn't part of the word in an ad. */
export function skillBase(skill: string): string {
  return normalized(skill)
    .replace(/\s*\(.*\)$/u, "")
    .trim();
}

/** Old `profile_skills`: base → the skill as written; one letter ("C", "R") would match inside "C++" or "R&D". */
export function profileSkills(skills: string[]) {
  const out = new Map<string, string>();
  for (const skill of skills) {
    const base = skillBase(skill);
    if (base.length > 1) out.set(base, skill);
  }
  return { bases: out, find: skillMatcher([...out.values()]) };
}

/** Without AI: skills the text names that the profile has / doesn't list, and the wishes and exclusions found. */
export interface SuggestionCheck {
  have: string[];
  missing: string[];
  wishes: string[];
  excluded: string[];
  source: "snippet" | "ad";
}

export interface CheckedText {
  title: string;
  snippet: string;
  adText: string;
}

/** The term as the ad writes it ("Python", "Power BI"), not lower-cased. */
function label(term: string, text: string): string {
  return new RegExp(`(?<!${W})${escapeRe(term)}(?!${W})`, "iu").exec(text)?.[0] ?? term;
}

/** Old `suggestion_fit.fit`. `skills`: `profileSkills(profile.skills)`, passed in for a whole list. */
export function suggestionCheck(
  profile: Profile,
  suggestion: CheckedText,
  skills = profileSkills(profile.skills),
): SuggestionCheck {
  const text = [suggestion.title, suggestion.snippet, suggestion.adText].filter(Boolean).join(" ");
  const plain = normalized(text);
  const have = skills.find(text);
  const named = [...new Set(Array.from(plain.matchAll(VOCABULARY_RE), (m) => m[0]))];
  const missing = named
    .filter((term) => !skills.bases.has(term))
    .slice(0, 8)
    .map((term) => label(term, text));
  const prefs = matchPreferences(profile, suggestion.title, `${suggestion.snippet} ${suggestion.adText}`);
  return {
    have,
    missing,
    wishes: prefs.matched.map((item) => item.term),
    excluded: prefs.excluded,
    source: suggestion.adText ? "ad" : "snippet",
  };
}

/** Share of the named skills the profile has; `empty` when the text names none. */
export function skillShare(check: SuggestionCheck, empty: number): number {
  const named = check.have.length + check.missing.length;
  return named ? check.have.length / named : empty;
}
