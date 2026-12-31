// Field building blocks for the write schemas (brief rule 4: the schema is the only place field rules live).
// Shared by server and browser: forms read their limits from the same schema the server validates with.
// MESSAGES holds the default messages.
import { z } from "zod";

export const MESSAGES = {
  required: "Dieses Feld ist zwingend erforderlich.",
  email: "Bitte gültige E-Mail-Adresse eingeben.",
  url: "Bitte eine gültige Adresse eingeben.",
  integer: "Bitte eine ganze Zahl eingeben.",
  choice: "Bitte eine gültige Auswahl treffen. Dies ist keine gültige Auswahl.",
  maxLength: (limit: number, length: number) =>
    `Bitte sicherstellen, dass der Wert aus höchstens ${limit} Zeichen besteht. (Er besteht aus ${length} Zeichen.)`,
} as const;

z.config({
  customError(issue) {
    if (issue.code === "too_small" && issue.origin === "string" && issue.minimum === 1) return MESSAGES.required;
    if (issue.code === "invalid_type" && issue.input === undefined) return MESSAGES.required;
    if (issue.code === "too_big" && issue.origin === "string")
      return MESSAGES.maxLength(Number(issue.maximum), String(issue.input ?? "").length);
    if (issue.code === "invalid_format" && issue.format === "email") return MESSAGES.email;
    if (issue.code === "invalid_format" && issue.format === "url") return MESSAGES.url;
    if (issue.code === "invalid_value") return MESSAGES.choice;
    return undefined;
  },
});

/** Trimmed text up to `max` characters; required unless `optional`. */
export function text(max: number, { optional = false } = {}) {
  const base = z.string().trim().max(max);
  return optional ? base.default("") : base.min(1);
}

/** Trimmed, lower-cased e-mail address. */
export function email() {
  return z
    .string()
    .trim()
    .min(1)
    .max(254)
    .pipe(z.email())
    .transform((value) => value.toLowerCase());
}

/** A password: never trimmed, never echoed back to the form. */
export function password() {
  return z.string().min(1).max(4096);
}

/** A checkbox: present ("on", "true") means true. With `required`, an unticked box fails with `message`. */
export function checkbox(message?: string) {
  const base = z
    .union([z.string(), z.boolean(), z.undefined()])
    .transform((value) => value === true || value === "on" || value === "true" || value === "1");
  return message ? base.refine((value) => value, { message }) : base;
}

/** The longest value `schema` (a string field) accepts, for the form's `maxlength`. */
export function maxLength(schema: z.ZodType): number | undefined {
  // Through every pipe to the input string: email() is string → email → lower case, two pipes deep.
  let inner: z.ZodType = schema;
  while (inner instanceof z.ZodPipe) inner = inner.in as z.ZodType;
  const value = (inner as { maxLength?: number | null }).maxLength;
  return typeof value === "number" ? value : undefined;
}
