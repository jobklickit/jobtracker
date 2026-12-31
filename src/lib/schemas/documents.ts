// The documents' writes. One schema per write
// family; the editor reads its limits from here. Shared by server and browser, so the value lists are repeated from
// the database schema (tests/documents.test.ts checks they agree). The text limits are env-overridable on the server
// (LIMIT_LETTER, LIMIT_TEXT), so the schemas take them as arguments.
import { z } from "zod";
import { MESSAGES } from "./fields.ts";
import { REQUIRED } from "./job.ts";

export const DOCUMENT_KINDS = ["letter", "formal", "text"] as const;
export const LETTER_PARTS = ["anrede", "motivation", "qualifikation", "passung", "schluss"] as const;
export const WRITING_STYLES = ["sachlich", "persoenlich", "selbstbewusst", "knapp", "locker"] as const;
export const LETTER_FONTS = ["Libertinus Serif", "Liberation Sans", "New Computer Modern"] as const;
export const PARAGRAPH_MODES = ["shorter", "concrete", "tone", "evidence", "part"] as const;
export const CV_LAYOUTS = ["klassisch", "modern", "kompakt"] as const;

/** Characters of a document's text. */
export const LETTER_TEXT_MAX = 10_000;
/** Characters of writing notes and the selection instruction. */
export const NOTES_MAX = 2_000;
/** A typed subject; a longer one is only taken when it is an automatic subject. */
export const SUBJECT_MAX = 200;
export const TEMPLATE_NAME_MAX = 120;
export const WORDS_MIN = 50;
export const WORDS_MAX = 2000;

export const LANGUAGE_OFFERED = "Bitte eine angebotene Sprache auswählen.";
export const SUBJECT_TOO_LONG = "Höchstens 200 Zeichen für einen eigenen Betreff erlaubt.";

const absent = (value: unknown) => value === undefined;
const blankToNull = (value: unknown) => (value === "" ? null : value);

/**
 * A row id: digits, at least 1. A number too large for any row stays valid and simply finds nothing (a 404, as
 * before); anything else is refused with `message`.
 */
const recordId = (message = MESSAGES.integer) =>
  z
    .union([z.string(), z.number()], { error: (issue) => (issue.input === undefined ? REQUIRED : message) })
    .transform(String)
    .pipe(z.string().regex(/^\d+$/, message))
    .refine((value) => /[1-9]/.test(value), { message: "Stelle sicher, dass dieser Wert größer oder gleich 1 ist." })
    .transform((value) => (value.length > 15 ? Number.MAX_SAFE_INTEGER : Number(value)));

/** An integer from a form ("" counts as absent unless `nullable`). */
const integer = (min: number, max: number) =>
  z
    .union([z.string(), z.number()], { error: MESSAGES.integer })
    .transform(String)
    .pipe(
      z
        .string()
        .trim()
        .regex(/^-?\d{1,9}$/, MESSAGES.integer),
    )
    .transform(Number)
    .refine((value) => value >= min, { message: `Stelle sicher, dass dieser Wert größer oder gleich ${min} ist.` })
    .refine((value) => value <= max, { message: `Stelle sicher, dass dieser Wert kleiner oder gleich ${max} ist.` });

const uuid = z.string({ error: REQUIRED }).pipe(z.uuid({ error: "Muss eine gültige UUID sein." }));

/** The outline as the form sends it: one comma list ("" = nothing ticked), or a JSON list. */
const outline = z
  .union([z.string(), z.array(z.string())])
  .transform((value) => (Array.isArray(value) ? value : value.split(",").filter(Boolean)))
  .pipe(z.array(z.enum(LETTER_PARTS)).max(LETTER_PARTS.length));

/** The editor's state as every save and command sends it; absent fields keep their saved value. */
export const editorFields = (textMax = LETTER_TEXT_MAX, notesMax = NOTES_MAX) => ({
  text: z.string().max(textMax).optional(),
  title: z.string().max(2000).optional(),
  language: z
    .string()
    .max(10)
    .optional()
    .refine((value) => absent(value) || value === "" || /^(de|en|fr|es|it|nl|pt|pl|cs|sv|da|no|fi)$/.test(value!), {
      message: LANGUAGE_OFFERED,
    }),
  word_target: z.preprocess(blankToNull, integer(WORDS_MIN, WORDS_MAX).nullable().optional()),
  contact: z.preprocess(blankToNull, recordId().nullable().optional()),
  writing_style: z.enum(WRITING_STYLES).optional(),
  writing_notes: z.string().trim().max(notesMax).optional(),
  letter_font: z.enum(LETTER_FONTS).optional(),
  outline: outline.optional(),
});

/** Saves the editor (autosave, every 600 ms while typing, and before every command). */
export const saveInput = (textMax?: number, notesMax?: number) =>
  z.object({ id: recordId(), ...editorFields(textMax, notesMax) });

/** "+ Dokument": empty, a copy (Duplizieren), from a saved template, or a free text from a mail draft. */
export const createInput = z.object({
  request_id: uuid,
  kind: z.enum(DOCUMENT_KINDS, { error: (issue) => (issue.input === undefined ? REQUIRED : MESSAGES.choice) }),
  starter: z.string().max(40).optional(),
  copy_of: recordId().optional(),
  template: recordId().optional(),
});

export const deleteInput = z.object({ id: recordId() });

export const restoreInput = (textMax?: number, notesMax?: number) =>
  z.object({ id: recordId(), version: recordId(), ...editorFields(textMax, notesMax) });

export const saveTemplateInput = z.object({
  id: recordId(),
  template_name: z.string().max(TEMPLATE_NAME_MAX).optional(),
});

export const deleteTemplateInput = z.object({ template: recordId() });

/** "Entwurf schreiben" and "Mit KI umschreiben" (whole text, or a selection given as UTF-16 offsets). */
export const aiInput = (textMax = LETTER_TEXT_MAX, notesMax = NOTES_MAX) =>
  z.object({
    request_id: uuid,
    id: recordId(),
    ...editorFields(textMax, notesMax),
    selection_start: integer(0, 2_000_000_000).optional(),
    selection_end: integer(0, 2_000_000_000).optional(),
    selection_text: z.string().max(textMax).optional(),
    selection_instruction: z.string().trim().max(notesMax).optional(),
  });

/** One paragraph: shorter/concrete/tone (the caret's paragraph), evidence woven in, or a missing part written. */
export const paragraphInput = (textMax = LETTER_TEXT_MAX, notesMax = NOTES_MAX) =>
  z
    .object({
      request_id: uuid,
      id: recordId(),
      ...editorFields(textMax, notesMax),
      mode: z.enum(PARAGRAPH_MODES, { error: (issue) => (issue.input === undefined ? REQUIRED : MESSAGES.choice) }),
      paragraph: integer(0, 1000).optional(),
      paragraph_text: z.string().max(textMax).optional(),
      part: z.enum(LETTER_PARTS).optional(),
      evidence: z.string().max(500).optional(),
    })
    .superRefine((value, context) => {
      const needs =
        value.mode === "evidence" ? ["evidence"] : value.mode === "part" ? ["part"] : ["paragraph", "paragraph_text"];
      for (const name of needs)
        if (value[name as keyof typeof value] === undefined)
          context.addIssue({ code: "custom", message: REQUIRED, path: [name] });
    });

/** The tailored CV's "Layout" card: any of the four. */
export const cvSettingsInput = z.object({
  layout: z.enum(CV_LAYOUTS).optional(),
  length: z
    .union([z.literal("1"), z.literal("2"), z.literal(1), z.literal(2)], { error: MESSAGES.choice })
    .transform(Number)
    .optional(),
  language: z.enum(["de", "en"]).optional(),
  use_upload: z
    .union([z.boolean(), z.enum(["true", "false", "on", ""])], { error: MESSAGES.choice })
    .transform((value) => value === true || value === "true" || value === "on")
    .optional(),
});

export const cvToggleInput = z.object({ key: z.string({ error: REQUIRED }).max(40) });
