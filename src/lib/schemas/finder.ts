// Entdecken's writes: one schema per operation. Page actions post form
// fields; structured values (hand-set filters, a search's query, refinements) travel as JSON in one field. The old
// endpoint cut over-long text instead of refusing it; so do these.
import { z } from "zod";

export const INVALID = "Ungültige Angabe.";
export const WISH_MAX = 1000;
export const NAME_MAX = 200;
export const REASON_MAX = 500;
export const SEARCH_MAX = 4000;

/** Text from a field, trimmed and cut to `max` (the old `str(...).strip()[:max]`); absent is "". */
const cut = (max: number) =>
  z
    .unknown()
    .optional()
    .transform((value) => (value === undefined || value === null ? "" : String(value)).trim().slice(0, max));

/** A JSON value in a form field; a value that already is one (a JSON body) passes. */
const json = z.unknown().transform((value, ctx) => {
  if (typeof value !== "string") return value;
  if (!value.trim()) return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    ctx.addIssue({ code: "custom", message: INVALID });
    return z.NEVER;
  }
});

/** A row id; anything else is null (the command answers that the row is gone). */
const rowId = z
  .unknown()
  .optional()
  .transform((value) => {
    const text = String(value ?? "").trim();
    return /^\d{1,18}$/.test(text) ? Number(text) : null;
  });

export const searchInput = z.object({
  wish: cut(WISH_MAX),
  /** A job-database query string run as it is; absent: built from the wish. */
  filters: z
    .unknown()
    .transform((value) => (value === undefined || value === null ? null : String(value)))
    .optional()
    .transform((value) => value ?? null),
  hand: json.optional(),
});

export const refineInput = z.object({
  wish: cut(WISH_MAX),
  refinements: json.optional(),
  hand: json.optional(),
});

/** A search's query as the page got it; anything that isn't one is no search (the command says "Erst suchen"). */
const searchQuery = z
  .unknown()
  .optional()
  .transform((value) => {
    if (typeof value !== "string") return value;
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return undefined;
    }
  });

export const moreInput = z.object({ query: searchQuery, offset: z.unknown().optional() });

export const idInput = z.object({ id: rowId });

export const takeInput = z.object({ id: rowId, note: cut(100_000) });

export const dismissInput = z.object({ id: rowId, reason: cut(REASON_MAX) });

/** A saved search's fields; a field left out keeps the agent's current value. */
export const watchInput = z
  .object({
    id: z.unknown().optional(),
    agent: z.unknown().optional(),
    name: z.unknown().optional(),
    wish: z.unknown().optional(),
    search: z.unknown().optional(),
    every_hours: z.unknown().optional(),
    min_fit: z.unknown().optional(),
    commute: z.unknown().optional(),
    notify: z.unknown().optional(),
    hand: json.optional(),
  })
  .transform((fields) => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)));
