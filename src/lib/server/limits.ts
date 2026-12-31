// Upper bounds per account, so one account cannot fill the disk. Each can be raised for a
// self-hosted instance with an environment variable LIMIT_<NAME>, e.g. LIMIT_JOBS_PER_USER=5000.
import { ValidationError } from "./errors.ts";

const DEFAULTS = {
  JOBS_PER_USER: 500,
  SNAPSHOTS_PER_JOB: 3,
  /** Characters of captured listing text; longer captures are cut, not refused. */
  CAPTURE_TEXT: 30_000,
  /** Characters of JSON-LD once serialised; larger is dropped, the text stays. */
  STRUCTURED_DATA: 20_000,
  NOTE: 5_000,
  NOTES_PER_JOB: 30,
  /** Notes on the Notizen page without a job. */
  LOOSE_NOTES_PER_USER: 200,
  INTERVIEW_ITEMS_PER_JOB: 30,
  INTERVIEW_ROUNDS_PER_JOB: 10,
  CONTACTS_PER_JOB: 30,
  LETTER: 10_000,
  DOCUMENTS_PER_JOB: 10,
  /** Older versions are deleted. */
  LETTER_VERSIONS: 10,
  LETTER_TEMPLATES: 20,
  CV_ENTRIES: 50,
  /** Other free text: interview items, CV descriptions, writing notes. */
  TEXT: 2_000,
  SKILLS: 200,
  SKILL: 80,
} as const;

export type LimitName = keyof typeof DEFAULTS;

/** The limit, read at call time so tests and operators can override it with LIMIT_<NAME>. */
export function limit(name: LimitName): number {
  const value = Number.parseInt(process.env[`LIMIT_${name}`] ?? "", 10);
  return Number.isFinite(value) && value >= 0 ? value : DEFAULTS[name];
}

export function tooLong(what: string, max: number): string {
  return `${what} ist zu lang: höchstens ${max} Zeichen.`;
}

export function tooMany(what: string, max: number): string {
  return `Höchstens ${max} ${what}. Lösche zuerst ältere.`;
}

/** Throws (field `__all__` unless given) when `count` already reached the limit. */
export function checkCount(count: number, name: LimitName, what: string, field = "__all__"): void {
  const max = limit(name);
  if (count >= max) throw ValidationError.of(field, tooMany(what, max));
}
