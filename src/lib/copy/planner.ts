// German labels of the planner's values.
// The server sends the values; these name them, on the job page and on Start.
import type { Reminder, TaskCategory } from "../schemas/planner.ts";

/** "Gehört zu". */
export const CATEGORY_LABELS: Record<TaskCategory, string> = {
  general: "Allgemein",
  documents: "Unterlagen",
  interview: "Gespräch",
  followup: "Nachfassen",
};

/** "Erinnerung": an e-mail at 9:00 local time. */
export const REMINDER_LABELS: Record<Reminder, string> = {
  day: "Am Fälligkeitstag, 9:00",
  before: "1 Tag vorher",
  none: "Keine",
};

/** Where an open suggested step's call to action leads on its job page, and the button's label. */
export const STEP_CTA: Record<string, { tab: string; label: string }> = {
  receipt: { tab: "kommunikation", label: "Unterlagen öffnen" },
  prepare: { tab: "gespraech", label: "Vorbereiten" },
  followup: { tab: "kommunikation", label: "Nachfrage schreiben" },
  review: { tab: "uebersicht", label: "Ansehen" },
};

/** Document kinds as Start names a draft ("<title or kind> für <Firma> fertigstellen"). */
export const DOCUMENT_KIND_LABELS: Record<string, string> = {
  letter: "Motivationsschreiben",
  formal: "Formeller Brief",
  text: "Freier Text",
};
