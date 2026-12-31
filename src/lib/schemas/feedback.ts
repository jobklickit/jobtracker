// The feedback form.
import { z } from "zod";

/** Free text limit. */
export const FEEDBACK_MAX = 2000;

export const feedback = z.object({
  text: z
    .string()
    .trim()
    .min(1, "Dieses Feld darf nicht leer sein.")
    .max(FEEDBACK_MAX, `Stelle sicher, dass dieses Feld nicht mehr als ${FEEDBACK_MAX} Zeichen lang ist.`),
  /** The page the form was opened from; anything but a local path is dropped by the command. */
  page: z.string().default(""),
});
