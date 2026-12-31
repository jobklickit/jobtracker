// Start's list in the browser (old routes/(app)/Overview.svelte:47-137): the four groups and their own orders, the
// "Sortieren" choices, the status tabs, the search, and a row's words: status line, tone, track step, Passung.
import type { OverviewJob, Progress } from "#lib/server/features/jobs/overview.ts";

/** The avatar's two letters, as on the job page. */
export { initials } from "../jobs/initials.ts";

export type GroupId = "need" | "wait" | "saved" | "archiv";
export const GROUPS: readonly { id: GroupId; label: string; hint: string }[] = [
  { id: "need", label: "Braucht dich", hint: "Dringendstes zuerst" },
  { id: "wait", label: "Wartet auf Antwort", hint: "Längste Wartezeit zuerst" },
  { id: "saved", label: "Gemerkt", hint: "Beste Passung zuerst" },
  { id: "archiv", label: "Archiv", hint: "Neueste zuerst" },
];
/** Rows per group until "Alle N anzeigen". */
export const ROWS_SHOWN = 5;

/** Archiv collects archived jobs, rejections and saved jobs whose ad went offline. */
export function groupOf(job: OverviewJob): GroupId {
  if (job.archived || job.group === "done" || job.group === "offline") return "archiv";
  return job.group === "now" ? "need" : job.group;
}

/** Passung on the app's x/8 scale (as the search agents' "ab 6/8"), or null without a fit. */
export const eighths = (job: Pick<OverviewJob, "fit">): number | null =>
  job.fit === null ? null : Math.round(job.fit * 8);

type Order = (a: OverviewJob, b: OverviewJob) => number;
const byFit: Order = (a, b) => (eighths(b) ?? -1) - (eighths(a) ?? -1);
const time = (value: Date) => new Date(value).getTime();

/** Each group's own order; "need" keeps the server's "Nächster Schritt" order. */
export const GROUP_ORDER: Record<GroupId, Order> = {
  need: () => 0,
  wait: (a, b) => (a.applicationDate || "9999").localeCompare(b.applicationDate || "9999"),
  saved: byFit,
  archiv: (a, b) => time(b.updatedAt) - time(a.updatedAt),
};

export type SortId = "empfohlen" | "passung" | "fortschritt" | "az";
export const SORTS: readonly { id: SortId; label: string; hint: string }[] = [
  { id: "empfohlen", label: "Empfohlen", hint: "" },
  { id: "passung", label: "Passung", hint: "Beste Passung zuerst" },
  { id: "fortschritt", label: "Fortschritt", hint: "Weiteste zuerst" },
  { id: "az", label: "Firma A–Z", hint: "Firma A–Z" },
];
export const isSort = (value: unknown): value is SortId => SORTS.some((sort) => sort.id === value);

/** German collation, case and accents ignored; empty values last. */
const byText = (a: string, b: string) =>
  !a || !b ? Number(!a) - Number(!b) : a.localeCompare(b, "de", { sensitivity: "base" });

/** The other orders, applied inside every group after its own (stable: ties keep the group's order). */
export const SORT_ORDER: Record<Exclude<SortId, "empfohlen">, Order> = {
  passung: byFit,
  // Angebot, Gespräch, Beworben, Gemerkt; closed jobs last.
  fortschritt: (a, b) => stage(b) - stage(a),
  az: (a, b) => byText(a.company, b.company) || byText(a.title, b.title),
};

/** Case-insensitive substring over title, company, location and tags. */
export function matches(job: OverviewJob, needle: string): boolean {
  const term = needle.trim().toLowerCase();
  return (
    !term || [job.title, job.company, job.location, ...job.tags].some((field) => field.toLowerCase().includes(term))
  );
}

/** The jobs of `group` matching the search, in its own order, then in `sort`. */
export function groupRows(jobs: readonly OverviewJob[], group: GroupId, needle: string, sort: SortId): OverviewJob[] {
  const rows = jobs.filter((job) => groupOf(job) === group && matches(job, needle)).sort(GROUP_ORDER[group]);
  return sort === "empfohlen" ? rows : rows.sort(SORT_ORDER[sort]);
}

export type StatusId = "alle" | "gemerkt" | "beworben" | "gespraech" | "angebot" | "archiv";
/** The status tabs above the list (`?status=`); "Alle" shows the four groups, the others one flat list. */
export const STATUS_FILTERS: readonly { id: StatusId; label: string }[] = [
  { id: "alle", label: "Alle" },
  { id: "gemerkt", label: "Gemerkt" },
  { id: "beworben", label: "Beworben" },
  { id: "gespraech", label: "Gespräch" },
  { id: "angebot", label: "Angebot" },
  { id: "archiv", label: "Archiv" },
];
export const isStatusFilter = (value: unknown): value is StatusId =>
  STATUS_FILTERS.some((filter) => filter.id === value);

const BY_STATUS: Record<OverviewJob["status"], Exclude<StatusId, "alle">> = {
  NEW: "gemerkt",
  APPLIED: "beworben",
  INTERVIEW: "gespraech",
  OFFER: "angebot",
  REJECTED: "archiv",
};

/** A job's status tab: Archiv as the group (archived, rejected, offline), else its pipeline status. */
export const statusOf = (job: OverviewJob): Exclude<StatusId, "alle"> =>
  groupOf(job) === "archiv" ? "archiv" : BY_STATUS[job.status];

/** The jobs of one status tab matching the search: Empfohlen reads the groups top to bottom, else `sort`. */
export function statusRows(
  jobs: readonly OverviewJob[],
  status: Exclude<StatusId, "alle">,
  needle: string,
  sort: SortId,
): OverviewJob[] {
  const mine = jobs.filter((job) => statusOf(job) === status);
  const rows = GROUPS.flatMap((group) => groupRows(mine, group.id, needle, "empfohlen"));
  return sort === "empfohlen" ? rows : rows.sort(SORT_ORDER[sort]);
}

export const STAGES = ["Gemerkt", "Beworben", "Gespräch", "Angebot"] as const;
const PIPELINE = ["NEW", "APPLIED", "INTERVIEW", "OFFER"];

/** The track's current step, -1 for a rejected or archived job. */
export const stage = (job: OverviewJob): number =>
  job.archived || job.status === "REJECTED" ? -1 : PIPELINE.indexOf(job.status);

const ago = (days: number) => (days <= 0 ? "heute" : days === 1 ? "gestern" : `vor ${days} Tagen`);

/** The progress line under a row. */
export function progressText(progress: Progress): string {
  switch (progress.kind) {
    case "archived":
      return "Archiviert";
    case "rejected":
      return progress.withdrawn ? "Zurückgezogen" : "Absage";
    case "offline":
      return "Anzeige offline";
    case "followUp":
      return `${progress.days} Tage ohne Antwort`;
    case "deadline":
      return progress.days === 0
        ? "Frist heute"
        : progress.days === 1
          ? "Frist morgen"
          : `Frist in ${progress.days} Tagen`;
    case "overdue":
      return progress.count === 1 ? "1 Aufgabe überfällig" : `${progress.count} Aufgaben überfällig`;
    case "offer":
      return "Angebot erhalten";
    case "interview":
      return "Im Gespräch";
    case "applied":
      return `Beworben ${ago(progress.days)}`;
    case "draft":
      return "Entwurf angefangen";
    case "saved":
      return `Gemerkt ${ago(progress.days)}`;
  }
}

/** The status line's colour: red for a due follow-up, amber for a deadline or overdue tasks, ink in "Braucht dich". */
export function tone(job: OverviewJob): "danger" | "warn" | "ink" | "muted" {
  if (job.progress.kind === "followUp") return "danger";
  if (job.progress.kind === "deadline" || job.progress.kind === "overdue") return "warn";
  return groupOf(job) === "need" ? "ink" : "muted";
}

/** "Wird ausgewertet …" while the listing is processed, else the progress line. */
export const statusText = (job: OverviewJob): string =>
  job.processing ? "Wird ausgewertet …" : progressText(job.progress);

/** The ISO week number of a "YYYY-MM-DD" day. */
export function isoWeek(day: string): number {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7)); // the week's Thursday
  return Math.ceil(((date.getTime() - Date.UTC(date.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7);
}

/** The greeting by the server's hour. */
export function greeting(hour: number, firstName: string): string {
  const words = hour >= 5 && hour < 11 ? "Guten Morgen" : hour >= 11 && hour < 18 ? "Guten Tag" : "Guten Abend";
  return `${words}${firstName ? `, ${firstName}` : ""}.`;
}
