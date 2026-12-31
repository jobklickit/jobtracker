// How the planner shows a task:
// its state, the relative day, the due line, the call to action. Pure functions over the server's values and
// Berlin's "today", so the server render and the browser agree.
import { STEP_CTA } from "../../copy/planner.ts";
import type { Task } from "../../server/features/planner/rules.ts";

const utc = (day: string) => Date.parse(`${day}T00:00:00Z`);
const daysFrom = (today: string, day: string) => Math.round((utc(day) - utc(today)) / 86_400_000);

const dayMonth = (day: string) => `${day.slice(8, 10)}.${day.slice(5, 7)}.`;
const MONTHS = [
  "Januar",
  "Februar",
  "März",
  "April",
  "Mai",
  "Juni",
  "Juli",
  "August",
  "September",
  "Oktober",
  "November",
  "Dezember",
];
/** "2. November". */
export const dayMonthLong = (day: string) => `${Number(day.slice(8, 10))}. ${MONTHS[Number(day.slice(5, 7)) - 1]}`;

/** An open, dated task before today; an undated task is never late. */
export const isLate = (task: Pick<Task, "dueDate" | "completed">, today: string) =>
  !task.completed && task.dueDate !== null && task.dueDate < today;

/** "Heute", "Morgen", "Gestern", "in 3 Tagen", "vor 2 Tagen"; empty without a date. */
export function relativeDay(day: string | null, today: string): string {
  if (!day) return "";
  const days = daysFrom(today, day);
  if (days === 0) return "Heute";
  if (days === 1) return "Morgen";
  if (days === -1) return "Gestern";
  return days > 0 ? `in ${days} Tagen` : `vor ${-days} Tagen`;
}

/** The Aufgaben row's prefix: "Erledigt", "Angepasst", "Vorgeschlagen" or nothing. */
export function statusPrefix(task: Task): string {
  if (task.completed) return "Erledigt";
  if (!task.suggestionKey) return "";
  return task.modified ? "Angepasst" : "Vorgeschlagen";
}

/** The Aufgaben row's due line: "bis 31.10., 10:30", "überfällig seit 2.11." or "ohne Datum". */
export function dueLine(task: Task, today: string): string {
  if (!task.dueDate) return "ohne Datum";
  const time = task.dueTime ? `, ${task.dueTime}` : "";
  return `${isLate(task, today) ? "überfällig seit" : "bis"} ${dayMonth(task.dueDate)}${time}`;
}

/** "Als Nächstes"'s when-pill: "Überfällig seit 2. November" or "Heute", "In 3 Tagen", plus ", 09:30". */
export function whenPill(task: Task, today: string): string {
  if (!task.dueDate) return "";
  const relative = relativeDay(task.dueDate, today);
  const day = isLate(task, today)
    ? `Überfällig seit ${dayMonthLong(task.dueDate)}`
    : relative.charAt(0).toUpperCase() + relative.slice(1);
  return day + (task.dueTime ? `, ${task.dueTime}` : "");
}

/** An open suggested step's call to action on its job page; none for own tasks and done steps. */
export function cta(task: Task, jobId: number): { href: string; label: string } | null {
  const target = STEP_CTA[task.suggestionKey];
  if (!target || task.completed) return null;
  return { href: `/jobs/${jobId}#${target.tab}`, label: target.label };
}
