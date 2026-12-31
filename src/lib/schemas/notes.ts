// Notes: one schema per write, for the job page's Notizen card and
// the Notizen page alike. The text limit is env-overridable on the server (LIMIT_NOTE), so the schemas take it as an
// argument; forms build them with the default and read their `maxlength` from there.
import { z } from "zod";
import { MESSAGES } from "./fields.ts";

/** Characters of a note's text (the server passes `limit("NOTE")`). */
export const NOTE_TEXT_MAX = 5000;
/** Characters of a note's title (the column). */
export const NOTE_TITLE_MAX = 200;

export const EMPTY_NOTE = "Schreib etwas in die Notiz.";
export const NOTHING_TO_CHANGE = "Bitte Text oder Anheften angeben.";

/** A row id from a form field or JSON. */
function recordId(message: string) {
  return z
    .union([z.string(), z.number()], { error: message })
    .transform(String)
    .pipe(z.string().regex(/^\d{1,18}$/, message))
    .transform(Number);
}

/** The job a note is filed under: an id, or empty / null for "ohne Zuordnung". */
const jobRef = z
  .union([z.string(), z.number(), z.null()], { error: MESSAGES.integer })
  .transform((value) => (value === null || value === "" ? null : String(value)))
  .pipe(
    z
      .string()
      .regex(/^\d{1,18}$/, MESSAGES.integer)
      .transform(Number)
      .nullable(),
  );

/** "true" / "false" from a form, or a boolean from JSON. */
const flag = z
  .union([z.boolean(), z.enum(["true", "false", "on"])], { error: MESSAGES.choice })
  .transform((value) => value === true || value === "true" || value === "on");

/**
 * A new note: on the job page (`job` set, text only) or the Notizen page (`job` empty, maybe a title). It needs text
 * or a title. `key` is the client's UUID that makes a retry return the note saved before (see server/idempotency.ts).
 */
export const noteAdd = (textMax = NOTE_TEXT_MAX) =>
  z
    .object({
      text: z.string().max(textMax).default(""),
      title: z.string().max(NOTE_TITLE_MAX).default(""),
      job: jobRef.default(null),
      key: z
        .string({ error: "Ungültiger Schlüssel." })
        .optional()
        .transform((value) => value || undefined)
        .pipe(z.uuid({ error: "Ungültiger Schlüssel." }).optional()),
    })
    .refine((note) => note.text.trim() || note.title.trim(), { message: EMPTY_NOTE, path: ["text"] });

/**
 * Changes to a note: only the fields present change ("Speichern sends only what changed"). Text is stored as typed
 * (whitespace only becomes empty, and the note then disappears from the lists); the title trimmed. `job` empty files
 * it "ohne Zuordnung".
 */
export const noteEdit = (textMax = NOTE_TEXT_MAX) =>
  z
    .object({
      id: recordId("Ungültige Notiz."),
      text: z.string().max(textMax).optional(),
      title: z.string().max(NOTE_TITLE_MAX).optional(),
      pinned: flag.optional(),
      job: jobRef.optional(),
    })
    .refine(
      (note) =>
        note.text !== undefined || note.title !== undefined || note.pinned !== undefined || note.job !== undefined,
      { message: NOTHING_TO_CHANGE, path: ["text"] },
    );

/** Deleting a note. */
export const noteRef = z.object({ id: recordId("Ungültige Notiz.") });

export type NoteAdd = z.output<ReturnType<typeof noteAdd>>;
export type NoteEdit = z.output<ReturnType<typeof noteEdit>>;
