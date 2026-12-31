// The job page's writes.
// One schema per write;
// the forms read their limits from here. Shared by server and browser, so the value lists are repeated from the
// database schema (tests/job-header.test.ts checks they agree).
import { z } from "zod";
import { MESSAGES } from "./fields.ts";

export const JOB_STATUSES = ["NEW", "APPLIED", "INTERVIEW", "OFFER", "REJECTED"] as const;
export const WORK_MODES = ["", "remote", "hybrid", "onsite", "unknown"] as const;
export const SALUTATIONS = ["", "Frau", "Herr"] as const;

/** The header serializer's message for a missing status or date. */
export const REQUIRED = "Dieses Feld ist erforderlich.";
export const INVALID_DATE = "Bitte ein gültiges Datum eingeben.";
export const TOO_MANY_TAGS = "Maximal 10 Tags mit jeweils 40 Zeichen.";
export const MAX_TAGS = 10;
export const TAG_LENGTH = 40;

/** A posted value that is absent or empty counts as missing. */
const blankToUndefined = (value: unknown) => (value === "" || value === null ? undefined : value);

/** A "YYYY-MM-DD" date that exists in the calendar. */
const isoDate = z
  .string({ error: (issue) => (issue.input === undefined ? REQUIRED : INVALID_DATE) })
  .trim()
  .refine(
    (value) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const day = new Date(`${value}T00:00:00Z`);
      return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value);
    },
    { message: INVALID_DATE },
  );

const requiredDate = z.preprocess(blankToUndefined, isoDate);

/** Trimmed text up to `max`; absent means "keep the saved value". */
const keep = (max: number) => z.string().trim().max(max).optional();

/** "Auf „Beworben“ setzen", "Absage erhalten": any status may follow any other. */
export const statusInput = z.object({
  status: z.preprocess(
    blankToUndefined,
    z.enum(JOB_STATUSES, { error: (issue) => (issue.input === undefined ? REQUIRED : MESSAGES.choice) }),
  ),
});

/** "Bewerbung abgeschickt am". */
export const applicationDateInput = z.object({ application_date: requiredDate });

/** "Angaben bearbeiten": fields left out keep their value; an empty date is not sent, so it cannot be cleared here. */
export const detailsInput = z.object({
  title: keep(500),
  company: keep(300),
  location: keep(300),
  url: keep(2000).refine((value) => !value || /^https?:\/\/[^\s/?#]+[^\s]*$/i.test(value), {
    message: MESSAGES.url,
  }),
  work_mode: z.enum(WORK_MODES).optional(),
  application_date: z.preprocess(blankToUndefined, isoDate.optional()),
});

/** The Details card's tags: "+" adds one, × removes one; `tags` (comma separated) replaces the list. */
export const tagsInput = z.object({
  tags: z.string().max(5000).optional(),
  add_tag: z.string().max(TAG_LENGTH).optional(),
  remove_tag: z.string().max(TAG_LENGTH).optional(),
});

/** The heart: 1–3 stars, or none. */
export const interestInput = z.object({
  interest: z.preprocess(
    (value) => (value === "" || value === undefined ? null : value),
    z.union([z.literal(null), z.enum(["1", "2", "3"]).transform(Number), z.literal([1, 2, 3])], {
      error: "Wähle 1 bis 3 Sterne.",
    }),
  ),
});

/** "Anzeigentext einfügen": the ad's text when the fetch fails or needs a login. */
export const CAPTURE_TEXT = 30_000;
export const captureInput = z.object({
  text: z
    .string({ error: "Bitte den Anzeigentext einfügen." })
    .max(CAPTURE_TEXT)
    .refine((value) => value.trim() !== "", { message: "Bitte den Anzeigentext einfügen." }),
});

/** An Ansprechperson (the sheet "Person hinzufügen" / "Ansprechperson bearbeiten"). */
export const contactInput = z.object({
  salutation: z.preprocess((value) => value ?? "", z.enum(SALUTATIONS)),
  name: z
    .string({ error: REQUIRED })
    .trim()
    .max(200)
    .refine((value) => value !== "", { message: "Dieses Feld darf nicht leer sein." }),
  role: z.string().trim().max(200).default(""),
  email: z
    .string()
    .trim()
    .max(254)
    .default("")
    .refine((value) => !value || z.email().safeParse(value).success, { message: MESSAGES.email }),
  phone: z.string().trim().max(50).default(""),
});

export type ContactInput = z.output<typeof contactInput>;
