// Write schemas of the staff area (/admin). Lists are paged
// (100 rows), and an action applies to the rows ticked on one page.
import { z } from "zod";

export const PAGE_SIZE = 100;

/** The message for an action without ticked rows. */
export const NOTHING_SELECTED =
  "Es müssen Objekte aus der Liste ausgewählt werden, um Aktionen durchzuführen. Es wurden keine Objekte geändert.";

/** The ticked rows (`id`, repeated). */
const ids = z.preprocess(
  (value) => (value === undefined || value === "" ? [] : Array.isArray(value) ? value : [value]),
  z
    .array(z.coerce.number().int().positive())
    .min(1, NOTHING_SELECTED)
    .max(PAGE_SIZE)
    .transform((list) => [...new Set(list)]),
);

/** A list page's query string: search words and page number. */
export const listQuery = z.object({
  q: z.string().trim().max(200).catch(""),
  page: z.coerce.number().int().min(1).catch(1),
});

export const setUsersActive = z.object({
  id: ids,
  active: z.enum(["true", "false"]).transform((value) => value === "true"),
});

/** The AI allowance actions of the old user admin (superusers only). */
export const allowanceChanges = ["reset", "unlimited", "limited"] as const;
export const changeAiAllowance = z.object({ id: ids, change: z.enum(allowanceChanges) });
