// The Gespräch tab's writes.
// One schema per write; forms read their limits from here. The text limits are env-overridable on the
// server (LIMIT_TEXT, LIMIT_NOTE), so the item and round schemas take them as arguments.
import { z } from "zod";
import { MESSAGES } from "./fields.ts";

export const INTERVIEW_ITEM_KINDS = ["question", "ask"] as const;
export const INTERVIEW_MODES = ["site", "video", "phone"] as const;
export type InterviewItemKind = (typeof INTERVIEW_ITEM_KINDS)[number];
export type InterviewMode = (typeof INTERVIEW_MODES)[number];

/** Characters of a question and its answer notes (the server passes `limit("TEXT")`). */
export const ITEM_TEXT_MAX = 2000;
/** Characters of a reflection ("Wie lief's?") and of an interview note. */
export const REFLECTION_MAX = 5000;
/** A round's name and where it takes place (the columns). */
export const ROUND_NAME_MAX = 60;
export const LOCATION_MAX = 300;

// The round fields' messages.
const DRF = {
  required: "Dieses Feld ist erforderlich.",
  blank: "Dieses Feld darf nicht leer sein.",
  integer: "Eine gültige Ganzzahl ist erforderlich.",
  boolean: "Muss ein gültiger Wahrheitswert sein.",
  date: "Datum hat das falsche Format. Nutze stattdessen eines dieser Formate: YYYY-MM-DD.",
  time: "Zeitangabe hat das falsche Format. Nutze stattdessen eines dieser Formate: hh:mm[:ss[.uuuuuu]].",
  choice: (value: unknown) => `"${String(value)}" ist keine gültige Option.`,
  maxLength: (max: number) => `Stelle sicher, dass dieses Feld nicht mehr als ${max} Zeichen lang ist.`,
  min: (min: number) => `Stelle sicher, dass dieser Wert größer oder gleich ${min} ist.`,
  max: (max: number) => `Stelle sicher, dass dieser Wert kleiner oder gleich ${max} ist.`,
};

const blankToMissing = (value: unknown) => (value === "" || value === null ? undefined : value);

const positiveId = z
  .union([z.string(), z.number()], { error: DRF.integer })
  .transform(String)
  .pipe(
    z
      .string()
      .trim()
      .regex(/^-?\d{1,18}$/, DRF.integer),
  )
  .transform(Number)
  .refine((value) => value >= 1, DRF.min(1));

/** A record id (a question, a round, a contact); required. */
function recordId() {
  return z.preprocess(blankToMissing, positiveId);
}

/** A record id that may be missing. */
function optionalRecordId() {
  return z.preprocess(blankToMissing, positiveId.optional());
}

/** The round a write is for: an id, or nothing for the first round (also while it is not saved yet). */
const roundRef = optionalRecordId().transform((value) => value ?? null);

const kind = z.enum(INTERVIEW_ITEM_KINDS, { error: (issue) => (issue.input ? DRF.choice(issue.input) : DRF.required) });

/** "true" / "false" from a form, or a boolean from JSON. */
const bool = z
  .union([z.boolean(), z.enum(["true", "false"])], {
    error: (issue) => (issue.input === undefined ? DRF.required : DRF.boolean),
  })
  .transform((value) => value === true || value === "true");

/** The client's UUID that makes a retry answer what the first request saved (server/idempotency.ts). */
const key = z
  .string({ error: "Ungültiger Schlüssel." })
  .optional()
  .transform((value) => value || undefined)
  .pipe(z.uuid({ error: "Ungültiger Schlüssel." }).optional());

/** A new question of the user ("Eigene Frage hinzufügen"); a tip is never taken from the browser. */
export const itemCreate = (textMax = ITEM_TEXT_MAX) =>
  z.object({
    round: roundRef,
    key,
    kind: z.enum(INTERVIEW_ITEM_KINDS, {
      error: (issue) =>
        issue.input === undefined || issue.input === ""
          ? MESSAGES.required
          : `Bitte eine gültige Auswahl treffen. ${String(issue.input)} ist keine gültige Auswahl.`,
    }),
    // Surrounding whitespace is dropped, then it is required.
    prompt: z.string({ error: MESSAGES.required }).trim().min(1).max(textMax),
  });

/** "Als vorbereitet markieren" (`prepared`) or taking a suggestion (`selected`). */
export const itemState = z.object({
  id: recordId(),
  flag: z.enum(["prepared", "selected"], {
    error: (issue) => (issue.input === undefined ? DRF.required : DRF.choice(issue.input)),
  }),
  value: bool,
});

/** A question or a note, by id. */
export const itemRef = z.object({ id: recordId() });

/** The answer notes, saved while typing; stored trimmed. */
export const itemAnswer = (textMax = ITEM_TEXT_MAX) =>
  z.object({ id: recordId(), answer: z.string().trim().max(textMax).default("") });

/** "Vorschläge holen" for a round, both kinds or one. */
export const prepRequest = z.object({
  round: roundRef,
  kind: z.preprocess((value) => (value === "" ? undefined : value), kind.optional()),
});

/** A round (deleting it, "Dankesmail als Aufgabe"); none is the first round. */
export const roundRequest = z.object({ round: roundRef });

/** A "YYYY-MM-DD" that exists. */
function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value);
}

/** DRF's TimeField input: "hh:mm[:ss[.uuuuuu]]", answered as "HH:MM:SS". */
function readTime(value: string): string | null {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?$/.exec(value);
  if (!match) return null;
  const [hour, minute, second] = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  if (hour > 23 || minute > 59 || second > 59) return null;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(hour)}:${two(minute)}:${two(second)}`;
}

/** A value that may be cleared: "" and null clear it (null), absent leaves it alone (undefined). */
const clearable = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === "" ? null : value), schema.nullable().optional());

/**
 * A round's fields, each optional: the date sheet sends the appointment, "Wie lief's?" rating and reflection. An
 * empty date removes the appointment; an empty start, end, contact or rating clears it. The end must be after the
 * start (checked by the command, which knows the stored start).
 */
export const roundSave = (reflectionMax = REFLECTION_MAX) =>
  z.object({
    round: roundRef,
    name: z.string().trim().min(1, DRF.blank).max(ROUND_NAME_MAX, DRF.maxLength(ROUND_NAME_MAX)).optional(),
    date: clearable(z.string().trim().refine(isIsoDate, DRF.date)),
    start: clearable(
      z
        .string()
        .trim()
        .refine((value) => readTime(value) !== null, DRF.time)
        .transform((value) => readTime(value)!),
    ),
    end: clearable(
      z
        .string()
        .trim()
        .refine((value) => readTime(value) !== null, DRF.time)
        .transform((value) => readTime(value)!),
    ),
    mode: z.enum(INTERVIEW_MODES, { error: (issue) => DRF.choice(issue.input) }).optional(),
    location: z.string().trim().max(LOCATION_MAX, DRF.maxLength(LOCATION_MAX)).optional(),
    contact: clearable(
      z
        .union([z.string(), z.number()], { error: DRF.integer })
        .transform(String)
        .pipe(
          z
            .string()
            .trim()
            .regex(/^-?\d{1,18}$/, DRF.integer),
        )
        .transform(Number)
        .refine((value) => value >= 1, DRF.min(1)),
    ),
    rating: clearable(
      z
        .union([z.string(), z.number()], { error: DRF.integer })
        .transform(String)
        .pipe(
          z
            .string()
            .trim()
            .regex(/^-?\d{1,3}$/, DRF.integer),
        )
        .transform(Number)
        .refine((value) => value >= 1, DRF.min(1))
        .refine((value) => value <= 5, DRF.max(5)),
    ),
    // Kept as typed.
    reflection: z.string().max(reflectionMax, DRF.maxLength(reflectionMax)).optional(),
  });

export type RoundSave = z.output<ReturnType<typeof roundSave>>;
