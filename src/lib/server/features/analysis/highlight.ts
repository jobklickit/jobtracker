// Marking text in already sanitised job-description HTML, and grounding AI output in it. Pure
// functions, no database: the user's skills in <mark class="skill">, and the AI's quotes only where they occur in the
// ad. Vectors recorded from the old code: tests/fixtures/digest.json.
import { decodeHTML } from "entities";
import { casefold } from "../finder/match.ts";

const TAG = /(<[^>]*>)/;
const IS_TAG = /^<[^>]*>$/;
const HEADING = /^<(\/?)h[1-6]\b/i;
// Python's \w in a str pattern: letters, numbers and the underscore of any script.
const WORD = String.raw`[\p{L}\p{N}_]`;

/** html.escape(value, quote=False): what the sanitiser writes for text. */
const escapeText = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** re.escape for a RegExp with the `u` flag (which refuses escapes of non-syntax characters). */
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** str.split() + " ".join: whitespace collapsed, ends trimmed. */
const collapse = (value: string) => value.split(/\s+/).filter(Boolean).join(" ");

/** Length in code points, as Python counts it. */
const length = (value: string) => [...value].length;

/** The visible text of an HTML fragment, whitespace collapsed. */
export function plainText(fragment: string | null | undefined): string {
  return collapse(decodeHTML((fragment ?? "").replace(/<[^<>]*>/g, " ")));
}

/** Whether `quote` occurs in `text` (a plainText), ignoring case and whitespace differences. */
export function grounded(quote: string | null | undefined, text: string): boolean {
  const needle = collapse(quote ?? "");
  return Boolean(needle) && casefold(text).includes(casefold(needle));
}

/**
 * Wraps the first occurrence of `needle` that lies inside one text segment (between tags) in before/after. Returns
 * [html, wrapped]. A needle spanning a tag boundary is not wrapped; attributes are never touched.
 */
export function wrapFirst(
  fragment: string,
  needle: string | null | undefined,
  before: string,
  after: string,
  { word = false, skipHeadings = false } = {},
): [string, boolean] {
  const words = escapeText((needle ?? "").trim())
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return [fragment, false];
  let pattern = words.map(escapeRegExp).join(String.raw`\s+`);
  if (word) pattern = `(?<!${WORD})${pattern}(?!${WORD})`;
  const regex = new RegExp(pattern, "iu");
  const parts = fragment.split(TAG);
  let inHeading = false;
  for (const [i, part] of parts.entries()) {
    if (IS_TAG.test(part)) {
      const heading = HEADING.exec(part);
      if (heading) inHeading = !heading[1];
      continue;
    }
    if (skipHeadings && inHeading) continue;
    const match = regex.exec(part);
    if (match) {
      parts[i] = part.slice(0, match.index) + before + match[0] + after + part.slice(match.index + match[0].length);
      return [parts.join(""), true];
    }
  }
  return [fragment, false];
}

// Where a profile skill's qualifier starts: "English (Fluent)", "Englisch – C1", "Python: 5 Jahre", "Deutsch, Muttersprache".
const QUALIFIER = /\s*(?:\(|\s[-–]\s|:|,).*/g;
// Common languages only, German ads vs. English profiles and back.
const ALIASES: Record<string, string> = {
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
  const out = [skill, ...(length(core) > 1 && core !== skill ? [core] : [])];
  return [
    ...out,
    ...out.filter((value) => Object.hasOwn(ALIASES, casefold(value))).map((value) => ALIASES[casefold(value)]!),
  ];
}

/** Word edges that also work for "C++", "C#", ".NET": no letter or digit directly before or after. */
const alternation = (keywords: string[]) =>
  `(?<!${WORD})(?:${keywords.map((keyword) => escapeRegExp(escapeText(keyword))).join("|")})(?!${WORD})`;

const matchers = new Map<string, { regex: RegExp; source: Map<string, string> }>();

/** The pattern for a profile's skills and the map back from each searchable form to the skill as written. */
function matcher(keywords: string[]) {
  const cacheKey = JSON.stringify(keywords);
  const cached = matchers.get(cacheKey);
  if (cached) return cached;
  const source = new Map<string, string>();
  for (const keyword of keywords)
    for (const variant of variants(keyword)) if (!source.has(casefold(variant))) source.set(casefold(variant), keyword);
  // Longest first, so "TypeScript" wins over "Script" where both are skills.
  const ordered = [...new Set(keywords.flatMap(variants))].sort((a, b) => length(b) - length(a));
  const exact = ordered.filter((keyword) => length(keyword) <= 2);
  const loose = ordered.filter((keyword) => length(keyword) > 2);
  const parts = [];
  if (loose.length) parts.push(`(?i:${alternation(loose)})`);
  if (exact.length) parts.push(alternation(exact));
  const built = { regex: new RegExp(parts.join("|"), "gu"), source };
  if (matchers.size > 256) matchers.clear();
  matchers.set(cacheKey, built);
  return built;
}

/** The keywords whose forms were seen, in profile order. */
function inOrder(keywords: string[], seen: Set<string>, source: Map<string, string>): string[] {
  const hits = new Set([...seen].filter((form) => source.has(form)).map((form) => source.get(form)!));
  return keywords.filter((keyword) => hits.has(keyword));
}

/**
 * Returns [html, found]: every skill wrapped in <mark class="skill"> in the text between tags, and the skills that
 * occur, in profile order. Short skills (up to 2 characters, e.g. "R", "Go") must match their case, so ordinary words
 * are not marked; longer ones match in any case.
 */
export function highlight(fragment: string, skills: readonly string[]): [string, string[]] {
  const keywords = skills.map((skill) => skill.trim()).filter(Boolean);
  if (!fragment || !keywords.length) return [fragment, []];
  const { regex, source } = matcher(keywords);
  const seen = new Set<string>();
  // Only text between tags: attributes (href, title) and tag names stay untouched.
  const out = fragment
    .split(TAG)
    .map((part) =>
      IS_TAG.test(part)
        ? part
        : part.replace(regex, (match) => {
            seen.add(casefold(decodeHTML(match)));
            return `<mark class="skill">${match}</mark>`;
          }),
    )
    .join("");
  return [out, inOrder(keywords, seen, source)];
}

/** The skills that occur in plain text, in profile order: what highlight() would mark, without building HTML. */
export function found(text: string, skills: readonly string[]): string[] {
  const keywords = skills.map((skill) => skill.trim()).filter(Boolean);
  if (!text || !keywords.length) return [];
  const { regex, source } = matcher(keywords);
  const seen = new Set([...escapeText(text).matchAll(regex)].map((match) => casefold(decodeHTML(match[0]))));
  return inOrder(keywords, seen, source);
}
