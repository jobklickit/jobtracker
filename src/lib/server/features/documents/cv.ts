// The Lebenslauf adapted for one job: the profile's CV data, reweighted by the AI. The AI
// only picks, orders and shortens: every entry it returns must be one of the profile's experiences or educations (by
// id) and every skill one of the profile's skills; titles, employers and dates always come from the profile. Anything
// else is dropped, again on every read, since the profile can change later. Pure functions; no database.
import { CV_HEADINGS } from "../../../copy/documents.ts";
import type { TailoredCvChange, TailoredCvData } from "../../db/schema/documents.ts";

/** Spoken languages listed as skills ("Englisch C1", "English (fluent)") go under "Sprachen", not "Skills". */
const LANGUAGE_WORDS = new Set([
  ..."deutsch englisch französisch spanisch italienisch niederländisch portugiesisch polnisch russisch türkisch".split(
    " ",
  ),
  ..."arabisch chinesisch japanisch koreanisch schwedisch dänisch norwegisch finnisch tschechisch griechisch".split(
    " ",
  ),
  ..."ukrainisch kroatisch ungarisch rumänisch".split(" "),
  ..."german english french spanish italian dutch portuguese polish russian turkish arabic chinese mandarin".split(" "),
  ..."japanese korean swedish danish norwegian finnish czech greek ukrainian".split(" "),
]);

export type CvLanguage = "de" | "en";

export const HEADINGS = CV_HEADINGS;

const MAX_TEXT = 1500;

export const isLanguage = (skill: string): boolean =>
  LANGUAGE_WORDS.has(
    skill
      .trim()
      .toLowerCase()
      .split(/[\s(:,/-]+/)[0] ?? "",
  );

/** "MM/YYYY" of a "YYYY-MM-DD" date. */
const month = (day: string) => `${day.slice(5, 7)}/${day.slice(0, 4)}`;

function dates(start: string | null, end: string | null, language: CvLanguage): string {
  if (!start && !end) return "";
  if (start && !end) return `${HEADINGS[language].since} ${month(start)}`;
  if (!start) return month(end!);
  return `${month(start)} – ${month(end!)}`;
}

export interface CvEntry {
  id: number;
  title: string;
  org: string;
  when: string;
  description: string;
}

export interface BaseCv {
  name: string;
  headline: string;
  contacts: string[];
  summary: string;
  experience: CvEntry[];
  education: CvEntry[];
  skills: string[];
  languages: string[];
}

/** The profile as the CV reads it: entries in the profile's order (experience newest start first). */
export interface CvProfile {
  name: string;
  postalCode: string;
  city: string;
  email: string;
  phone: string;
  website: string;
  skills: string[];
  experiences: {
    id: number;
    title: string;
    company: string;
    location: string;
    start: string;
    end: string | null;
    description: string;
  }[];
  educations: {
    id: number;
    institution: string;
    degree: string;
    location: string;
    start: string | null;
    end: string | null;
    description: string;
  }[];
}

const joined = (separator: string, parts: (string | null | undefined)[]) => parts.filter(Boolean).join(separator);

/** The plain CV from the profile, before any tailoring. */
export function profileCv(profile: CvProfile, language: CvLanguage = "de"): BaseCv {
  const experience = profile.experiences.map((entry) => ({
    id: entry.id,
    title: entry.title,
    org: joined(", ", [entry.company, entry.location]),
    when: dates(entry.start, entry.end, language),
    description: entry.description.trim(),
  }));
  const education = profile.educations.map((entry) => ({
    id: entry.id,
    title: entry.degree || entry.institution,
    org: joined(", ", [entry.degree ? entry.institution : "", entry.location]),
    when: dates(entry.start, entry.end, language),
    description: entry.description.trim(),
  }));
  return {
    name: profile.name,
    headline: education[0]?.title ?? "",
    contacts: [
      joined(" ", [profile.postalCode, profile.city]),
      joined(", ", [profile.email, profile.phone]),
      profile.website,
    ].filter(Boolean),
    summary: "",
    experience,
    education,
    skills: profile.skills.filter((skill) => !isLanguage(skill)),
    languages: profile.skills.filter((skill) => isLanguage(skill)),
  };
}

/** What the AI sees: the entries by id and the skills; no name or contact details. */
export function material(base: BaseCv): [string, string][] {
  const out: [string, string][] = [];
  for (const kind of ["experience", "education"] as const)
    for (const entry of base[kind])
      out.push([`${kind}-${entry.id}`, joined(" · ", [entry.title, entry.org, entry.when, entry.description])]);
  if (base.skills.length) out.push(["skills", base.skills.join(", ")]);
  return out;
}

export interface CleanCv {
  headline: string;
  summary: string;
  experience: { id: number; description: string }[];
  education: { id: number; description: string }[];
  skills: string[];
}

/** Python's str.casefold for the letters skills hold. */
const casefold = (value: string) => value.toLowerCase().replaceAll("ß", "ss");

/** Python's str() of a JSON value, as `str(raw.get(...) or "")` saw it. */
const asText = (value: unknown) => (typeof value === "string" ? value : value ? String(value) : "");

/** The AI's answer reduced to what the profile backs: known ids, known skills, no longer texts. */
export function clean(raw: TailoredCvData | Record<string, unknown>, base: BaseCv): CleanCv {
  const data = raw as Record<string, unknown>;
  const out: CleanCv = {
    headline: asText(data.headline).trim().slice(0, 150),
    summary: asText(data.summary).trim().slice(0, MAX_TEXT),
    experience: [],
    education: [],
    skills: [],
  };
  for (const kind of ["experience", "education"] as const) {
    const known = new Map(base[kind].map((entry) => [entry.id, entry]));
    const seen = new Set<number>();
    const items = Array.isArray(data[kind]) ? (data[kind] as Record<string, unknown>[]) : [];
    for (const item of items) {
      const entry = known.get(item?.id as number);
      if (!entry || seen.has(entry.id)) continue; // an entry the profile doesn't have: invented, dropped
      seen.add(entry.id);
      let description = asText(item.description).trim();
      // Only ever shorter or refocused: a description where there was none, or a much longer one, isn't kept.
      if (!entry.description || description.length > entry.description.length * 1.2 + 40)
        description = entry.description;
      out[kind].push({ id: entry.id, description: description.slice(0, MAX_TEXT) });
    }
  }
  const spelled = new Map(base.skills.map((skill) => [casefold(skill), skill]));
  const skills = Array.isArray(data.skills) ? (data.skills as unknown[]) : [];
  out.skills = [
    ...new Set(
      skills
        .filter((skill): skill is string => typeof skill === "string")
        .map((skill) => spelled.get(casefold(skill.trim())))
        .filter((skill): skill is string => Boolean(skill)),
    ),
  ];
  return out;
}

/** One toggleable change per part of the CV the tailoring touched, with the AI's reason. */
export function changesFor(
  data: CleanCv,
  base: BaseCv,
  reasons: { part: string; id: number; why: string }[] = [],
): TailoredCvChange[] {
  const why = new Map<string, string>();
  for (const reason of reasons) {
    let key = reason.part ?? "";
    if (key === "experience" || key === "education") key = `${key}:${reason.id}`;
    if (!why.has(key)) why.set(key, asText(reason.why).trim().slice(0, 200));
  }
  const changes: TailoredCvChange[] = [];
  const add = (key: string, title: string) => changes.push({ key, title, why: why.get(key) ?? "", applied: true });
  if (data.headline && data.headline !== base.headline) add("headline", "Titelzeile angepasst");
  if (data.summary) add("summary", "Kurzprofil auf die Stelle zugeschnitten");
  const name = (entry: CvEntry) => {
    const org = entry.org.split(",")[0]!;
    return org && org !== entry.title ? `${entry.title}, ${org}` : entry.title;
  };
  for (const [kind, label] of [
    ["experience", "Erfahrung"],
    ["education", "Ausbildung"],
  ] as const) {
    const entries = new Map(base[kind].map((entry) => [entry.id, entry]));
    const order = data[kind].map((item) => item.id);
    const original = base[kind].map((entry) => entry.id).slice(0, order.length);
    if (order.length && order.join() !== original.join()) {
      const first = entries.get(order[0]!)!;
      const moved = first.id !== base[kind][0]!.id;
      add(`${kind}_order`, moved ? `„${name(first)}“ nach oben` : `${label} neu sortiert`);
    }
    for (const item of data[kind]) {
      const entry = entries.get(item.id)!;
      if (item.description !== entry.description) {
        const verb = !item.description
          ? "ohne Beschreibung"
          : item.description.length < entry.description.length
            ? "gekürzt"
            : "angepasst";
        add(`${kind}:${entry.id}`, `„${name(entry)}“ ${verb}`);
      }
    }
  }
  if (data.skills.length && data.skills.join("\u0000") !== base.skills.join("\u0000"))
    add("skills", data.skills.length < base.skills.length ? "Skills sortiert und gekürzt" : "Skills sortiert");
  return changes;
}

export interface ShownEntry extends CvEntry {
  changed: boolean;
}

/** The CV as shown and printed: `changed` names the top-level parts a change touched. */
export interface CvContent extends Omit<BaseCv, "experience" | "education"> {
  experience: ShownEntry[];
  education: ShownEntry[];
  changed: string[];
}

/**
 * The profile's data with the applied changes. Entries carry `changed` while a change touches them; anything no
 * longer in the profile is left out; entries the AI did not rank keep their place after the ranked ones.
 */
export function rendered(
  base: BaseCv,
  tailored: { data: TailoredCvData; changes: TailoredCvChange[] } | null,
): CvContent {
  const data = clean(tailored?.data ?? {}, base);
  const applied = new Set((tailored?.changes ?? []).filter((change) => change.applied).map((change) => change.key));
  const out: CvContent = {
    ...base,
    experience: [],
    education: [],
    changed: [],
  };
  if (applied.has("headline") && data.headline) {
    out.headline = data.headline;
    out.changed.push("headline");
  }
  if (applied.has("summary") && data.summary) {
    out.summary = data.summary;
    out.changed.push("summary");
  }
  for (const kind of ["experience", "education"] as const) {
    const entries: ShownEntry[] = base[kind].map((entry) => ({ ...entry, changed: false }));
    if (applied.has(`${kind}_order`) && data[kind].length) {
      const rank = new Map(data[kind].map((item, i) => [item.id, i]));
      // A stable sort, like Python's.
      entries.sort((a, b) => (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size));
      if (entries.length) entries[0]!.changed = true;
    }
    const descriptions = new Map(data[kind].map((item) => [item.id, item.description]));
    for (const entry of entries)
      if (applied.has(`${kind}:${entry.id}`) && descriptions.has(entry.id)) {
        entry.description = descriptions.get(entry.id)!;
        entry.changed = true;
      }
    out[kind] = entries;
  }
  if (applied.has("skills") && data.skills.length) {
    out.skills = data.skills;
    out.changed.push("skills");
  }
  return out;
}

const ENGLISH = new Set(["the", "and", "you", "with", "our", "for", "are", "will"]);
const GERMAN = new Set(["und", "der", "die", "das", "mit", "wir", "sie", "für", "ist"]);

/** "en" when the letter is set to English or the ad reads as English, else "de". A word count, no AI. */
export function adLanguage(letterLanguage: string | null, posting: string): CvLanguage {
  if (letterLanguage === "de" || letterLanguage === "en") return letterLanguage;
  const words = (posting.toLowerCase().match(/[a-zäöüß]+/g) ?? []).slice(0, 3000);
  const english = words.filter((word) => ENGLISH.has(word)).length;
  const german = words.filter((word) => GERMAN.has(word)).length;
  return english > german ? "en" : "de";
}

/** The Typst payload of the CV (cv.typ). */
export function cvPayload(content: CvContent, settings: { layout: string; length: number; language: CvLanguage }) {
  const entry = (e: ShownEntry) => ({ title: e.title, org: e.org, when: e.when, description: e.description });
  return {
    name: content.name,
    headline: content.headline,
    contacts: content.contacts,
    summary: content.summary,
    skills: content.skills,
    languages: content.languages,
    experience: content.experience.map(entry),
    education: content.education.map(entry),
    headings: HEADINGS[settings.language],
    layout: settings.layout,
    length: settings.length,
    lang: settings.language,
  };
}
