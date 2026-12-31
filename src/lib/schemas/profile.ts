// The profile page's writes.
// One schema per write; the forms read their limits
// from here. Shared by server and browser.
import { z } from "zod";
import { MESSAGES } from "./fields.ts";

/** The message for an invalid choice, which names the refused value. */
export const choiceMessage = (value: unknown) =>
  `Bitte eine gültige Auswahl treffen. ${String(value)} ist keine gültige Auswahl.`;
export const INVALID_DATE = "Bitte ein gültiges Datum eingeben.";
export const END_BEFORE_START = "Das Ende liegt vor dem Anfang.";
export const DESCRIPTION_MAX = 2_000;

/** Trimmed optional text; absent is "". */
const optional = (max: number) => z.preprocess((value) => value ?? "", z.string().trim().max(max));
/** Trimmed required text. */
const required = (max: number) => z.preprocess((value) => value ?? "", z.string().trim().min(1).max(max));

/** A web address: a value without a scheme gets "https://"; http(s) and ftp(s) with a real host only. */
const website = z.preprocess(
  (value) => value ?? "",
  z
    .string()
    .trim()
    .max(200)
    .transform((value) => (value && !/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? `https://${value}` : value))
    .refine(
      (value) => {
        if (!value) return true;
        if (/\s/.test(value)) return false;
        try {
          const url = new URL(value);
          const host = url.hostname;
          return (
            ["http:", "https:", "ftp:", "ftps:"].includes(url.protocol) &&
            (host === "localhost" || /\.[a-z¡-￿-]{2,}\.?$/i.test(host) || /^[\d.]+$/.test(host))
          );
        } catch {
          return false;
        }
      },
      { message: MESSAGES.url },
    ),
);

const optionalEmail = z.preprocess(
  (value) => value ?? "",
  z
    .string()
    .trim()
    .max(254)
    .refine((value) => !value || z.email().safeParse(value).success, { message: MESSAGES.email }),
);

/** The longest value of each Persönliche Angaben field (the form's `maxlength`). */
export const DETAILS_MAX = {
  first_name: 150,
  last_name: 150,
  email: 254,
  phone: 50,
  website: 200,
  street: 200,
  postal_code: 20,
  city: 100,
  country: 100,
} as const;

/** Persönliche Angaben: the name (on the user) and the contact details (on the profile). */
export const detailsInput = z.object({
  first_name: optional(DETAILS_MAX.first_name),
  last_name: optional(DETAILS_MAX.last_name),
  email: optionalEmail,
  phone: optional(DETAILS_MAX.phone),
  website,
  street: optional(DETAILS_MAX.street),
  postal_code: optional(DETAILS_MAX.postal_code),
  city: optional(DETAILS_MAX.city),
  country: optional(DETAILS_MAX.country),
});
export type DetailsInput = z.output<typeof detailsInput>;

/** A form field that may come once (a string) or repeated (an array). */
const list = z.preprocess(
  (value) => (value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]),
  z.array(z.string()),
);

/** A select of numbers with "" for none; absent is none. */
const numberChoice = (choices: readonly number[]) =>
  z.preprocess(
    (value) => (value === undefined || value === null ? "" : String(value)),
    z
      .string()
      .refine((value) => value === "" || choices.map(String).includes(value), {
        error: (issue) => choiceMessage(issue.input),
      })
      .transform((value) => (value === "" ? null : Number(value))),
  );

const textChoice = (choices: readonly string[]) =>
  z.preprocess(
    (value) => (value === undefined || value === null ? "" : String(value)),
    z.string().refine((value) => choices.includes(value), { error: (issue) => choiceMessage(issue.input) }),
  );

export const COMMUTE_MINUTES = [30, 45, 60, 90] as const;
export const SEARCH_RADII = [10, 25, 50, 100] as const;
export const COMMUTE_MODES = ["", "transit", "bike", "car", "walk"] as const;
export const WORK_MODES = ["", "hybrid", "remote", "onsite"] as const;
/** Characters of one group's own terms ("Eigene Begriffe"). */
export const EXTRA_MAX = 8_100;
export const SEARCH_NOTES_MAX = 2_000;

/**
 * Suchwünsche, saved together. Each term group: the chosen options (which must be offered: the user's own or a
 * preset, checked by the command) plus own terms in `<group>_extra`, comma or newline separated. Fields left out are
 * cleared, as the old form did.
 */
export const preferencesInput = z.object({
  wanted_job_types: list,
  wanted_job_types_extra: optional(EXTRA_MAX),
  wanted_fields: list,
  wanted_fields_extra: optional(EXTRA_MAX),
  excluded_keywords: list,
  excluded_keywords_extra: optional(EXTRA_MAX),
  search_notes: optional(SEARCH_NOTES_MAX),
  max_commute_minutes: numberChoice(COMMUTE_MINUTES),
  commute_mode: textChoice(COMMUTE_MODES),
  work_mode_preference: textChoice(WORK_MODES),
  search_radius_km: numberChoice(SEARCH_RADII),
});
export type PreferencesInput = z.output<typeof preferencesInput>;

/** "Skill hinzufügen": several, comma or newline separated. */
export const SKILLS_INPUT_MAX = 16_200;
export const skillsAddInput = z.object({ skills: z.preprocess((value) => value ?? "", z.string()) });

/** "Oft gefragt, fehlt im Profil" → "+ ins Profil": the skill as listed there. */
export const skillFromJobsInput = z.object({
  experienceId: z.coerce.number().int().positive().optional(),
  name: z
    .string({ error: "Bitte einen Skill angeben." })
    .refine((name) => name.trim() !== "", "Bitte einen Skill angeben."),
});

/** One skill as it is in the profile (remove, merge, group and level). */
export const skillInput = z.object({ skill: z.preprocess((value) => value ?? "", z.string()) });

export const skillMetaInput = z.object({
  skill: z.preprocess((value) => value ?? "", z.string()),
  group: z.preprocess((value) => value ?? "", z.string()),
  level: z.preprocess((value) => value ?? "", z.string()),
});

/** "2024-03" (an <input type="month">) → "2024-03-01"; "" → null. */
const month = (isRequired: boolean) =>
  z.preprocess(
    (value) => (value === undefined || value === null ? "" : String(value).trim()),
    z
      .string()
      .refine((value) => value !== "" || !isRequired, { message: MESSAGES.required })
      .refine(
        (value) => {
          if (!value) return true;
          const match = /^(\d{4})-(\d{1,2})$/.exec(value);
          return Boolean(match && +match[2]! >= 1 && +match[2]! <= 12 && +match[1]! >= 1);
        },
        { message: INVALID_DATE },
      )
      .transform((value) => {
        if (!value) return null;
        const [year, monthNumber] = value.split("-");
        return `${year}-${monthNumber!.padStart(2, "0")}-01`;
      }),
  );

/** The entry being edited; absent creates one. A malformed id is a missing entry (404). */
const entryId = z.preprocess(
  (value) => (value === undefined || value === null || value === "" ? undefined : String(value)),
  z
    .string()
    .optional()
    .transform((value) => (value === undefined ? null : /^\d{1,15}$/.test(value) ? Number(value) : -1)),
);

/** The longest title, company, degree, institution and place of an entry. */
export const ENTRY_TEXT_MAX = 200;

const endAfterStart = (entry: { start: string | null; end: string | null }, ctx: z.RefinementCtx) => {
  if (entry.start && entry.end && entry.end < entry.start)
    ctx.addIssue({ code: "custom", path: ["end"], message: END_BEFORE_START });
};

/** A Berufserfahrung: Position, Firma, Von (required), Bis, Ort, Aufgaben. */
export const experienceInput = z
  .object({
    id: entryId,
    title: required(ENTRY_TEXT_MAX),
    company: required(ENTRY_TEXT_MAX),
    start: month(true),
    end: month(false),
    location: optional(ENTRY_TEXT_MAX),
    description: optional(DESCRIPTION_MAX),
  })
  .superRefine(endAfterStart);
export type ExperienceInput = z.output<typeof experienceInput>;

/** An Ausbildung: Abschluss, Schule oder Hochschule (required), Von, Bis (both optional), Ort, Schwerpunkt. */
export const educationInput = z
  .object({
    id: entryId,
    degree: optional(ENTRY_TEXT_MAX),
    institution: required(ENTRY_TEXT_MAX),
    start: month(false),
    end: month(false),
    location: optional(ENTRY_TEXT_MAX),
    description: optional(DESCRIPTION_MAX),
  })
  .superRefine(endAfterStart);
export type EducationInput = z.output<typeof educationInput>;

/** Deleting an entry. */
export const entryDeleteInput = z.object({ id: entryId });

/** An interest or a suggestion's term. */
export const TERM_REQUIRED = "Bitte einen Begriff mit höchstens 80 Zeichen angeben.";
export const termInput = z.object({
  term: z.preprocess(
    (value) => value ?? "",
    z
      .string()
      .refine((value) => value.trim() !== "" && [...value].length <= 80, { message: TERM_REQUIRED })
      .transform((value) => value.split(/\s+/).filter(Boolean).join(" ")),
  ),
});

/** × on a learned exclusion. */
export const learnedTermInput = z.object({
  term: z.preprocess(
    (value) => value ?? "",
    z.string().refine((value) => value.trim() !== "", { message: "Bitte einen Begriff angeben." }),
  ),
});
