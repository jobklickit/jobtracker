// Pure parsing of a captured snapshot: schema.org JobPosting first, the page title and
// text as the fallback. No AI; phase 4 adds the AI extraction on top.
import { decodeHTML } from "entities";
import type { Skill } from "../../db/schema/index.ts";
import { collapse, cut } from "./extract.ts";

/** Bump when the parse result changes, so stored analyses are re-parsed. 8: the page text is the description. */
export const PARSER_VERSION = 8;

// schema.org employmentType values; publishers sometimes put internal codes there ("1").
const EMPLOYMENT_TYPES = new Set([
  "FULL_TIME",
  "PART_TIME",
  "CONTRACTOR",
  "TEMPORARY",
  "INTERN",
  "VOLUNTEER",
  "PER_DIEM",
  "OTHER",
]);

// "Befristet: 1 Jahr", "befristet auf 24 Monate", "Befristung zunächst für 2 Jahre", "unbefristet". German only.
const FIXED_TERM =
  /(?<![\p{L}\p{N}_])befrist(?:et|ung)(?![\p{L}\p{N}_])[\s:]*(?:(?:auf|für|bis zu|zunächst|von)\s+)*(\d+(?:[.,]\d+)?)\s*(jahre?n?|monate?n?)(?![\p{L}\p{N}_])/iu;
const PERMANENT = /(?<![\p{L}\p{N}_])unbefristet/iu;
// Stops at the next "<": with `[^>]` a page of nothing but "<" took quadratic time.
const TAG = /<[^<>]+>/g;

export interface Parsed {
  title: string;
  company: string;
  location: string;
  /** HTML; sanitised when rendered. */
  description: string;
  employmentType: string;
  remoteType: string;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string;
  /** "json-ld" or "page-title". */
  source: string;
  /** "json-ld" or "page-text". */
  descriptionSource: string;
  datePosted: string | null;
  validThrough: string | null;
  contractTerm: string;
  /** Requirements the publisher listed; null when there were none. */
  requirements: { required: Skill[]; optional: Skill[] } | null;
}

type Node = Record<string, unknown>;
const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && !Array.isArray(value);

/** html.unescape */
export const unescape = (value: string) => decodeHTML(value);

/** html.escape with quote=True */
export const escape = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");

/** The visible text of an HTML fragment, whitespace collapsed. */
export function plainText(fragment: string): string {
  return collapse(unescape((fragment ?? "").replace(TAG, " ")));
}

export function contractTerm(text: string): string {
  const match = FIXED_TERM.exec(text);
  if (match) {
    const unit = match[2]!.toLowerCase().startsWith("jahr") ? "Jahr" : "Monat";
    const label = match[1] === "1" ? unit : unit === "Jahr" ? "Jahre" : "Monate";
    return `Befristet, ${match[1]} ${label}`;
  }
  return PERMANENT.test(text) ? "Unbefristet" : "";
}

function types(node: Node): unknown[] {
  const type = node["@type"] ?? [];
  return Array.isArray(type) ? type : [type];
}

/** Depth-first search for a JobPosting in (lists of / @graph of) JSON-LD. */
export function findJobPosting(data: unknown): Node | null {
  if (Array.isArray(data)) {
    for (const item of data) {
      const found = findJobPosting(item);
      if (found) return found;
    }
    return null;
  }
  if (isNode(data)) {
    if (types(data).includes("JobPosting")) return data;
    return findJobPosting(data["@graph"] ?? []);
  }
  return null;
}

function name(value: unknown): string {
  if (isNode(value)) return typeof value.name === "string" ? value.name : value.name == null ? "" : String(value.name);
  return typeof value === "string" ? value : "";
}

function location(value: unknown): string {
  const out: string[] = [];
  for (const place of Array.isArray(value) ? value : [value]) {
    if (!isNode(place)) continue;
    const address = place.address ?? place;
    if (typeof address === "string") {
      out.push(address);
      continue;
    }
    if (!isNode(address)) continue;
    const bits = [address.addressLocality, name(address.addressCountry)].filter(
      (bit): bit is string => typeof bit === "string" && bit !== "",
    );
    out.push(bits.join(", "));
  }
  return out.filter(Boolean).join("; ");
}

function num(value: unknown): number | null {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value !== "number" && typeof value !== "string") return null;
  // Swiss sites group thousands with an apostrophe: "98'000", "1’200’000".
  const parsed = typeof value === "number" ? value : Number(value.trim().replace(/(?<=\d)['’](?=\d{3}(?!\d))/g, ""));
  return typeof value === "string" && !value.trim() ? null : Number.isFinite(parsed) ? parsed : null;
}

function salary(value: unknown): Pick<Parsed, "salaryMin" | "salaryMax" | "salaryCurrency"> {
  if (!isNode(value)) return { salaryMin: null, salaryMax: null, salaryCurrency: "" };
  const amount = value.value;
  // Some sites list it (["CHF"]); with several currencies none is the stated one.
  const currency = Array.isArray(value.currency) && value.currency.length !== 1 ? null : value.currency;
  const [low, high] = isNode(amount)
    ? [amount.minValue ?? amount.value, amount.maxValue ?? amount.value]
    : [amount, amount];
  return {
    salaryMin: num(low),
    salaryMax: num(high),
    salaryCurrency: cut(currency == null ? "" : String(currency), 3),
  };
}

/** JobPosting.description is HTML, sometimes entity-encoded ("&lt;p&gt;"). */
function html(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.includes("<") ? value : unescape(value);
}

function titleFromPageTitle(pageTitle: string): string {
  // "Title - Company" / "Title | Site"; site-specific parsers only if this demonstrably fails.
  for (const separator of [" | ", " - ", " – "])
    if (pageTitle.includes(separator)) return pageTitle.split(separator)[0]!.trim();
  return pageTitle.trim();
}

/** Captured page text as HTML paragraphs, line breaks kept. */
function textHtml(text: string): string {
  return (text ?? "")
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) => `<p>${escape(paragraph).replaceAll("\n", "<br>")}</p>`)
    .join("");
}

function employmentTypes(value: unknown): string {
  const values = Array.isArray(value) ? value : String(value ?? "").split(",");
  return values
    .map((v) => String(v).trim().toUpperCase())
    .filter((v) => EMPLOYMENT_TYPES.has(v))
    .join(", ");
}

function dateValue(value: unknown): string | null {
  if (value == null) return null;
  return cut(typeof value === "string" ? value : JSON.stringify(value), 40);
}

export function parse(pageTitle: string, rawText: string, structuredData: unknown): Parsed {
  const posting = findJobPosting(structuredData) ?? {};
  const found = Object.keys(posting).length > 0;
  let structured = html(posting.description);
  if (!plainText(structured)) structured = ""; // empty markup ("<p></p>") is no description
  const description = structured || textHtml(rawText);

  const requirements: Skill[] = [];
  for (const [field, category] of [
    ["skills", "expertise"],
    ["qualifications", "education"],
    ["experienceRequirements", "experience"],
  ] as const) {
    const value = posting[field];
    for (const item of Array.isArray(value) ? value : [value]) {
      const text = unescape(name(item).replace(TAG, " ")).trim();
      if (text) requirements.push({ name: text, category });
    }
  }

  // Some sites HTML-encode JSON-LD values ("T&#252;bingen"); JSON itself never needs entities.
  return {
    title: unescape(name(posting.title) || titleFromPageTitle(pageTitle ?? "")),
    company: unescape(name(posting.hiringOrganization)),
    location: unescape(location(posting.jobLocation)),
    description,
    employmentType: employmentTypes(posting.employmentType),
    remoteType: posting.jobLocationType === "TELECOMMUTE" ? "remote" : "",
    ...salary(posting.baseSalary),
    source: found ? "json-ld" : "page-title",
    descriptionSource: structured ? "json-ld" : "page-text",
    datePosted: dateValue(posting.datePosted),
    validThrough: dateValue(posting.validThrough),
    contractTerm: contractTerm(`${description.replace(TAG, " ")}\n${rawText ?? ""}`),
    requirements: requirements.length ? { required: requirements, optional: [] } : null,
  };
}

/** Plain text within the column limits; the description stays HTML. */
export function bounded(parsed: Parsed): Parsed {
  const fit = (value: string, max: number) => cut(plainText(value), max);
  return {
    ...parsed,
    title: fit(parsed.title, 500),
    company: fit(parsed.company, 300),
    location: fit(parsed.location, 300),
    employmentType: fit(parsed.employmentType, 100),
    remoteType: fit(parsed.remoteType, 20),
    salaryCurrency: fit(parsed.salaryCurrency, 3),
    contractTerm: fit(parsed.contractTerm, 60),
    datePosted: parsed.datePosted === null ? null : fit(parsed.datePosted, 40),
    validThrough: parsed.validThrough === null ? null : fit(parsed.validThrough, 40),
  };
}
