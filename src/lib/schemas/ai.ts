// AI configuration writes: a user's own model (Einstellungen → KI), the shared model and the task
// routes (staff area). The key is write-only: empty keeps the stored one, `clear_key` deletes it.
import { z } from "zod";
import { checkbox, MESSAGES, text } from "./fields.ts";

/** The task groups a route can serve; repeated from the database schema (tests/ai.test.ts checks they agree). */
export const TASK_GROUPS = ["capture", "profile", "matching", "summary", "writing", "interview", "workspace"] as const;

/** Trimmed text up to `max` characters, empty allowed (typed so the form can read the limit through the default). */
const optionalText = (max: number) => z.string().trim().max(max).default("");

/** Empty, or an http(s) address (200 characters). */
const baseUrl = z
  .string()
  .trim()
  .max(200)
  .refine((value) => value === "" || /^https?:\/\/[^\s/?#]+(?:[/?#]\S*)?$/i.test(value), MESSAGES.url)
  .default("");

/** Provider, model, key and base URL: the own model and the shared one (provider and model may stay empty). */
export const modelSettings = z.object({
  provider: optionalText(50),
  model: optionalText(200),
  // Surrounding spaces of a pasted key are dropped.
  api_key: optionalText(1000),
  // Absent from the posted form when unticked (an object key, unlike the settings' fieldwise switches).
  clear_key: checkbox().default(false),
  api_base: baseUrl,
});

/** One task route: replaces the shared model for a task group; provider and model are required. */
export const taskRoute = modelSettings.extend({
  task: z.enum(TASK_GROUPS),
  enabled: checkbox().default(false),
  provider: text(50),
  model: text(200),
});

/** A route by id (edit, delete). */
export const routeId = z.object({
  id: z.coerce.number({ error: "Ungültige Auswahl." }).int().positive("Ungültige Auswahl."),
});

/** A filter value; empty (the "Alle" choice) means no filter. */
const choice = (max: number) =>
  z.preprocess((value) => (value === "" ? undefined : value), z.string().trim().max(max).optional()).catch(undefined);

/** Filters of the staff usage list; `user` from the user list. */
export const usageQuery = z.object({
  q: z.string().trim().max(200).catch(""),
  page: z.coerce.number().int().min(1).catch(1),
  user: z.coerce.number().int().positive().optional().catch(undefined),
  shared_key: z.enum(["1", "0"]).optional().catch(undefined),
  automatic: z.enum(["1", "0"]).optional().catch(undefined),
  estimated: z.enum(["1", "0"]).optional().catch(undefined),
  blocked: z.enum(["1", "0"]).optional().catch(undefined),
  action: choice(50),
  provider: choice(50),
  model: choice(200),
  // Year, year-month or day: the date hierarchy's levels.
  date: z
    .string()
    .regex(/^\d{4}(-\d{2}(-\d{2})?)?$/)
    .optional()
    .catch(undefined),
});
