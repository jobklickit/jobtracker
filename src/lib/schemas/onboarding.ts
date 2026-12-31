// The onboarding's writes.
// Shared by the server,
// which validates with them, and the forms, which read their limits from them.
import { z } from "zod";
import { MESSAGES } from "./fields.ts";

/** The message for an invalid choice, naming the value. */
export const invalidChoice = (value: string) =>
  `Bitte eine gültige Auswahl treffen. ${value} ist keine gültige Auswahl.`;
export const INVALID_DATE = "Bitte ein gültiges Datum eingeben.";
export const END_BEFORE_START = "Das Ende liegt vor dem Anfang.";
/** Per term group of a question step (SearchPreferencesForm): at most 100 terms of 80 characters. */
export const TERMS_LIMIT = "Höchstens 100 Begriffe mit jeweils 80 Zeichen.";
export const termsLimit = (max: number) => `Höchstens ${max} Begriffe mit jeweils 80 Zeichen.`;

const optionalText = (max: number) => z.string().trim().max(max).default("");

/** A web address: without a scheme `https://` is assumed; empty is allowed. */
export function website() {
  return z
    .string()
    .trim()
    .max(200)
    .default("")
    .transform((value) => (value && !/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? `https://${value}` : value))
    .superRefine((value, context) => {
      if (value.length > 200) context.addIssue({ code: "custom", message: MESSAGES.maxLength(200, value.length) });
      else if (value && !isUrl(value)) context.addIssue({ code: "custom", message: MESSAGES.url });
    });
}

function isUrl(value: string): boolean {
  if (/\s/.test(value)) return false;
  try {
    const url = new URL(value);
    if (!["http:", "https:", "ftp:", "ftps:"].includes(url.protocol)) return false;
    return url.hostname === "localhost" || /^\[.+\]$/.test(url.hostname) || /\.[a-z0-9-]{2,}\.?$/i.test(url.hostname);
  } catch {
    return false;
  }
}

/** An optional e-mail address (blank allowed), as typed. */
export function optionalEmail() {
  return z
    .string()
    .trim()
    .max(254)
    .default("")
    .refine((value) => !value || z.email().safeParse(value).success, { message: MESSAGES.email });
}

/** Step 1, "Wie dürfen wir dich nennen?". */
export const nameStep = z.object({ first_name: z.string().trim().min(1).max(150) });

/** The review's name section (UserForm): both optional. */
export const reviewName = z.object({ first_name: optionalText(150), last_name: optionalText(150) });

/** The review's "Kontakt und Wohnort" (ProfileForm). */
export const reviewContact = z.object({
  email: optionalEmail(),
  phone: optionalText(50),
  website: website(),
  street: optionalText(200),
  postal_code: optionalText(20),
  city: optionalText(100),
  country: optionalText(100),
});
export type ContactInput = z.output<typeof reviewContact>;

/** The review's "Skills und Suchwünsche": one term per line (or comma separated), the notes, the draft version. */
export const reviewPreferences = z.object({
  skills: optionalText(16_200),
  wanted_job_types: optionalText(8100),
  wanted_fields: optionalText(8100),
  excluded_keywords: optionalText(8100),
  search_notes: optionalText(2000),
  version: z.string().min(1),
});

/** A month field (`<input type="month">`): "YYYY-MM", stored as the 1st of the month. */
const month = (required: boolean) =>
  z
    .string()
    .trim()
    .default("")
    .superRefine((value, context) => {
      if (!value) {
        if (required) context.addIssue({ code: "custom", message: MESSAGES.required });
      } else if (!/^\d{4}-\d{2}$/.test(value) || Number(value.slice(5)) < 1 || Number(value.slice(5)) > 12)
        context.addIssue({ code: "custom", message: INVALID_DATE });
    });

const entryBase = {
  entry_id: z
    .string()
    .trim()
    .default("")
    .refine((value) => !value || /^[1-9]\d{0,17}$/.test(value), { message: MESSAGES.integer }),
  source_key: optionalText(200),
  location: optionalText(200),
  description: optionalText(2000),
};

const endAfterStart = (entry: { start: string; end: string }, context: z.RefinementCtx) => {
  if (entry.start && entry.end && entry.end < entry.start)
    context.addIssue({ code: "custom", path: ["end"], message: END_BEFORE_START });
};

/** One "Berufserfahrung" row (ExperienceForm). */
export const reviewExperience = z
  .object({
    ...entryBase,
    title: z.string().trim().min(1).max(200),
    company: z.string().trim().min(1).max(200),
    start: month(true),
    end: month(false),
  })
  .superRefine(endAfterStart);

/** One "Ausbildung" row (EducationForm). */
export const reviewEducation = z
  .object({
    ...entryBase,
    degree: optionalText(200),
    institution: z.string().trim().min(1).max(200),
    start: month(false),
    end: month(false),
  })
  .superRefine(endAfterStart);

export const EXPERIENCE_FIELDS = ["title", "company", "start", "end", "location", "description"] as const;
export const EDUCATION_FIELDS = ["degree", "institution", "start", "end", "location", "description"] as const;
/** Rows per list in one submit (twice the entry limit, as the old formsets allowed). */
export const MAX_REVIEW_ROWS = 100;
export const tooManyRows = (max: number) => `Bitte höchstens ${max} Formulare abschicken.`;

/** Step 4's Umkreis: the offered values, plus 10 km saved before the options changed. */
export const ONBOARDING_RADII = ["25", "50", "100", "remote"] as const;
export const PLACE_RADII = ["", "10", "25", "50", "100", "remote"] as const;
export const placeStep = z.object({
  city: optionalText(100).transform((value) => value.split(/\s+/).filter(Boolean).join(" ")),
  radius: z
    .string()
    .default("")
    .refine((value) => (PLACE_RADII as readonly string[]).includes(value), {
      error: (issue) => invalidChoice(String(issue.input)),
    }),
});

/** Free text with own terms, beside the ticked ones. */
export const TERMS_EXTRA_MAX = 8100;
