// Stelle hinzufügen: the one schema of the new-job form's save.
// Shared by server and browser, so the form reads its limits from here; the status values are repeated from the
// database schema (tests/intake-page.test.ts checks they agree).
import { z } from "zod";
import { MESSAGES } from "./fields.ts";
import { NOTE_TEXT_MAX } from "./notes.ts";

/** The tabs of the page (`?step=`): Link, Text einfügen, Von Hand, Mehrere aus Datei. */
export const CAPTURE_STEPS = ["link", "text", "form", "file"] as const;
export type CaptureStep = (typeof CAPTURE_STEPS)[number];

export const INTAKE_STATUSES = ["NEW", "APPLIED", "INTERVIEW", "OFFER", "REJECTED"] as const;

export const URL_MAX = 2000;
export const TITLE_MAX = 500;
export const COMPANY_MAX = 300;
export const LOCATION_MAX = 300;

/** Title and company without a link or a pasted listing. */
export const NEEDS_SOURCE = "Ohne Link oder Anzeigentext ist dieses Feld erforderlich.";
/** The message for a tampered hidden `structured_data`. */
export const INVALID_JSON = "Bitte ein gültiges JSON-Objekt eingeben.";

/** "Mehrere aus Datei": the readable kinds. */
export const JOB_FILE_TYPES = ["csv", "docx", "json", "md", "odt", "pdf", "txt"] as const;
export const JOB_FILE_ACCEPT = JOB_FILE_TYPES.map((type) => `.${type}`).join(",");
export const JOB_FILE_MAX_MB = 10;
export const JOB_FILE_HELP = `Linkliste, Tabelle (CSV), JSON-Export, Notizen oder Anzeigen als PDF/Word. Höchstens ${JOB_FILE_MAX_MB} MB.`;

/** The upload's messages. */
export const JOB_FILE_MESSAGES = {
  required: "Dieses Feld ist zwingend erforderlich.",
  empty: "Die übertragene Datei ist leer.",
  tooLarge: `Die Datei ist größer als ${JOB_FILE_MAX_MB} MB.`,
  extension: (extension: string) =>
    `Dateiendung „${extension}“ ist nicht erlaubt. Erlaubte Dateiendungen sind: „${JOB_FILE_TYPES.join(", ")}“.`,
} as const;

/** The upload's problem (field `file`), or null when it may be read. */
export function jobFileProblem(file: { name: string; size: number } | null | undefined): string | null {
  if (!file || !file.name) return JOB_FILE_MESSAGES.required;
  if (file.size === 0) return JOB_FILE_MESSAGES.empty;
  // The extension, lower-cased: a leading dot alone (".txt") is no extension.
  const dot = file.name.lastIndexOf(".");
  const extension = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : "";
  if (!(JOB_FILE_TYPES as readonly string[]).includes(extension)) return JOB_FILE_MESSAGES.extension(extension);
  if (file.size > JOB_FILE_MAX_MB * 1024 * 1024) return JOB_FILE_MESSAGES.tooLarge;
  return null;
}

/** `?step=` as a tab; anything else is the Link tab. */
export function stepOf(value: string | null | undefined): CaptureStep {
  return CAPTURE_STEPS.find((step) => step === value) ?? "link";
}

function isWebUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && Boolean(url.hostname);
  } catch {
    return false;
  }
}

/** Optional trimmed text up to `max` characters. */
const optional = (max: number) => z.string().trim().max(max).default("");

/**
 * The new-job form. The server passes the note limit (env LIMIT_NOTE); `via=shortcut` marks a save that came
 * through the address-bar shortcut. Without a link or pasted text, title and company are required.
 */
export function intakeForm(noteMax = NOTE_TEXT_MAX) {
  return z
    .object({
      url: optional(URL_MAX).refine((value) => !value || isWebUrl(value), MESSAGES.url),
      // Kept as pasted: the listing's layout is the parser's input.
      text: z.string().default(""),
      title: optional(TITLE_MAX),
      company: optional(COMPANY_MAX),
      location: optional(LOCATION_MAX),
      status: z
        .union([z.literal(""), z.enum(INTAKE_STATUSES)])
        .default("")
        .transform((value) => value || "NEW"),
      // The listing's JSON-LD from "Übernehmen", carried in a hidden field.
      structured_data: z
        .string()
        .default("")
        .transform((value, context): unknown => {
          if (!value.trim()) return null;
          try {
            return JSON.parse(value) as unknown;
          } catch {
            context.addIssue({ code: "custom", message: INVALID_JSON });
            return z.NEVER;
          }
        }),
      note: z.string().trim().max(noteMax, `Die Notiz ist zu lang: höchstens ${noteMax} Zeichen.`).default(""),
      via: z.string().default(""),
    })
    .superRefine((fields, context) => {
      if (fields.url || fields.text.trim()) return;
      for (const key of ["title", "company"] as const)
        if (!fields[key]) context.addIssue({ code: "custom", path: [key], message: NEEDS_SOURCE });
    });
}

export type IntakeForm = z.output<ReturnType<typeof intakeForm>>;
