// The planner's writes.
// One schema per write; the forms read the
// title limit from here. Shared by server and browser, so the value lists are repeated from the database schema
// (tests/planner.test.ts checks they agree).
import { z } from "zod";
import { MESSAGES } from "./fields.ts";

export const TASK_CATEGORIES = ["general", "documents", "interview", "followup"] as const;
export const REMINDERS = ["day", "before", "none"] as const;
export type TaskCategory = (typeof TASK_CATEGORIES)[number];
export type Reminder = (typeof REMINDERS)[number];

/** Characters of a task's title (the column). */
export const TASK_TITLE_MAX = 200;
/** An interview entry without a title is called this. */
export const INTERVIEW_TITLE = "Vorstellungsgespräch";
/** The furthest a quick pick ("in N days") reaches. */
export const WHEN_MAX_DAYS = 365;
/** At most this many ids per Start operation. */
export const IDS_MAX = 500;

export const REQUIRED = "Dieses Feld ist erforderlich.";
export const INVALID_DATE = "Bitte ein gültiges Datum eingeben.";
export const INVALID_TIME = "Bitte eine gültige Uhrzeit eingeben.";
export const NO_COMPLETED = "Bitte einen Erledigt-Status angeben.";
export const NO_JOB_SELECTED = "Keine Bewerbung ausgewählt.";
export const NO_TASK_SELECTED = "Keine Aufgabe ausgewählt.";
export const GOAL_RANGE = "Gib ein Wochenziel zwischen 1 und 20 an.";

/** A "YYYY-MM-DD" date that exists in the calendar. */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value);
}

/** Accepted times: "HH:MM", "HH:MM:SS", "HH:MM:SS.ffffff"; answered as "HH:MM:SS". */
function readTime(value: string): string | null {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?$/.exec(value);
  if (!match) return null;
  const [hour, minute, second] = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  if (hour > 23 || minute > 59 || second > 59) return null;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(hour)}:${two(minute)}:${two(second)}`;
}

/** Text fields: a missing one is required, a non-text one refused; the checks keep their own messages. */
const text = z.string({
  error: (issue) =>
    issue.code === "invalid_type"
      ? issue.input === undefined
        ? MESSAGES.required
        : "Bitte gültige Textfelder angeben."
      : undefined,
});

/** A date or nothing ("Kein Datum"): "" and absent are null. */
const optionalDate = text
  .trim()
  .default("")
  .refine((value) => !value || isIsoDate(value), { message: INVALID_DATE })
  .transform((value) => value || null);

/** A time of day or nothing. */
const optionalTime = text
  .trim()
  .default("")
  .refine((value) => !value || readTime(value) !== null, { message: INVALID_TIME })
  .transform((value) => (value ? readTime(value) : null));

/** One line: the sheet's field is a textarea, the title goes into lists and reminder subjects. */
const title = text
  .trim()
  .min(1)
  .max(TASK_TITLE_MAX)
  .transform((value) => value.split(/\s+/).join(" "));

/** A choice; "" and absent keep the task's current one (undefined). */
const choice = <T extends readonly [string, ...string[]]>(values: T) =>
  z.preprocess((value) => (value === "" || value === null ? undefined : value), z.enum(values).optional());

/** "true" / "false" from a form, or a boolean from JSON. */
const flag = (message: string) =>
  z
    .union([z.boolean(), z.enum(["true", "false", "on"])], { error: message })
    .transform((value) => value === true || value === "true" || value === "on");

/** A task's id; anything else is as missing as a foreign task (the command answers 404). */
export const taskId = z
  .union([z.string(), z.number()])
  .transform(String)
  .pipe(z.string().regex(/^\d{1,18}$/))
  .transform(Number);

const key = z
  .string({ error: "Ungültiger Schlüssel." })
  .optional()
  .transform((value) => value || undefined)
  .pipe(z.uuid({ error: "Ungültiger Schlüssel." }).optional());

/** Days from `today` ("YYYY-MM-DD"), as "YYYY-MM-DD". */
export function addDays(today: string, days: number): string {
  const day = new Date(`${today}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

/**
 * A new task on the job page's add row. It is always dated: `when` = N (digits) is N days
 * from today (at most 365), else the given date, else today. An interview entry (`is_interview`) without a title is
 * a "Vorstellungsgespräch" and belongs to "Gespräch". `key` makes a retry return the task saved before.
 */
export const taskCreate = (today: string) =>
  z.preprocess(
    (input) => {
      if (!input || typeof input !== "object") return input;
      const fields = { ...(input as Record<string, unknown>) };
      const interview = fields.is_interview === true || fields.is_interview === "true" || fields.is_interview === "on";
      const when = String(fields.when ?? "date");
      if (/^\d+$/.test(when)) fields.due_date = addDays(today, Math.min(Number(when), WHEN_MAX_DAYS));
      else if (!fields.due_date) fields.due_date = today;
      if (interview && typeof (fields.title ?? "") === "string" && !String(fields.title ?? "").trim())
        fields.title = INTERVIEW_TITLE;
      return fields;
    },
    z.object({
      title,
      due_date: optionalDate,
      due_time: optionalTime,
      category: choice(TASK_CATEGORIES),
      remind: choice(REMINDERS),
      is_interview: flag(MESSAGES.choice).default(false),
      key,
    }),
  );

/**
 * Changes to a task from the edit sheet: title, date and time are always sent (an empty date is
 * "Kein Datum"); a category or reminder left out keeps the task's.
 */
export const taskEdit = z.object({
  id: taskId,
  title,
  due_date: optionalDate,
  due_time: optionalTime,
  category: choice(TASK_CATEGORIES),
  remind: choice(REMINDERS),
});

/** Ticking a task off or opening it again. */
export const taskDone = z.object({ id: taskId, completed: flag(NO_COMPLETED) });

/** Deleting a task (a suggested step is dismissed instead). */
export const taskRef = z.object({ id: taskId });

/** "Auf morgen" and the next-actions reschedule: a new date; title and time stay. */
export const taskReschedule = z.object({
  id: taskId,
  due_date: z.preprocess(
    (value) => (value === "" || value === null ? undefined : value),
    z
      .string({ error: (issue) => (issue.input === undefined ? REQUIRED : INVALID_DATE) })
      .trim()
      .refine(isIsoDate, { message: INVALID_DATE }),
  ),
});

/** The ids a Start operation works on: one or more (a repeated form field, comma separated, or a list), each at
 *  most once. */
const ids = z.preprocess(
  (value) =>
    value === undefined || value === ""
      ? []
      : Array.isArray(value)
        ? value
        : typeof value === "string"
          ? value.split(",")
          : [value],
  z
    .array(
      z
        .union([z.string(), z.number()])
        .transform(String)
        .pipe(z.string().regex(/^\d{1,18}$/, MESSAGES.integer)),
    )
    .min(1, NO_JOB_SELECTED)
    .max(IDS_MAX, `Höchstens ${IDS_MAX} Einträge.`)
    .transform((list) => [...new Set(list.map(Number))]),
);

/** Start's "Archivieren" (offline ads) and its "Rückgängig". */
export const jobIds = z.object({ ids });

/** Start's old tasks ("N abhaken") and follow-ups ("als nachgefasst markieren"), and their "Rückgängig". */
export const idsDone = z.object({
  ids,
  done: z.preprocess((value) => (value === "" ? undefined : value), flag(REQUIRED)),
});

/** "Ziel ändern": applications per week, 1 to 20. */
export const weeklyGoal = z.object({
  goal: z
    .union([z.number(), z.string()], { error: GOAL_RANGE })
    .transform((value) => (typeof value === "string" && /^\s*\d{1,3}\s*$/.test(value) ? Number(value) : value))
    .pipe(z.number({ error: GOAL_RANGE }).int(GOAL_RANGE).min(1, GOAL_RANGE).max(20, GOAL_RANGE)),
});
