// Start's three cards in the browser:
// the titles, lines and links built from the server's
// values. Pure functions, so they are tested without a DOM.
import { DOCUMENT_KIND_LABELS } from "../../copy/planner.ts";
import type { NextItem, Weekly } from "../../server/features/planner/rules.ts";
import type { StartCards } from "../../server/features/planner/start.ts";
import { addDays } from "../../schemas/planner.ts";

const NUMBERS: Record<number, string> = { 1: "eine", 2: "zwei", 3: "drei", 4: "vier", 5: "fünf" };

/** "1 Bewerbung" / "3 Bewerbungen". */
export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const utc = (day: string) => Date.parse(`${day}T00:00:00Z`);
const dayMonth = (day: string) => `${day.slice(8, 10)}.${day.slice(5, 7)}.`;
const berlinCalendar = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" });
const berlinDay = (at: Date | string) => berlinCalendar.format(new Date(at));

/** "heute", "gestern", "vor N Tagen" within a week, else "29.10.". */
export function relativeDay(at: Date | string, today: string): string {
  const day = berlinDay(at);
  const days = Math.round((utc(today) - utc(day)) / 86_400_000);
  if (days <= 0) return "heute";
  if (days === 1) return "gestern";
  return days < 7 ? `vor ${days} Tagen` : dayMonth(day);
}

/** Als Nächstes as the card shows it. */
export interface NextView {
  title: string;
  sub: string;
  href: string;
  action: string;
  when: string;
  late: boolean;
  progress: { done: number; total: number; label: string } | null;
}

/** Title, line, link and when-pill of one candidate. */
export function nextView(item: NextItem, today: string): NextView {
  const sub = item.company ? item.jobTitle : "";
  if (item.kind === "task")
    return {
      title: item.title,
      sub: item.company || item.jobTitle,
      href: `/jobs/${item.jobId}#action-${item.taskId}`,
      action: "Öffnen",
      when: item.due >= today ? "Fällig heute" : `Fällig seit ${dayMonth(item.due)}`,
      late: item.due < today,
      progress: null,
    };
  if (item.kind === "draft") {
    const document = item.documentTitle || DOCUMENT_KIND_LABELS[item.documentKind] || "Dokument";
    const name = item.company || item.jobTitle;
    return {
      title: name ? `${document} für ${name} fertigstellen` : `${document} fertigstellen`,
      sub,
      href: `/jobs/${item.jobId}?doc=${item.documentId}#kommunikation`,
      action: "Weiterschreiben",
      when: `Zuletzt ${relativeDay(item.updatedAt, today)}`,
      late: false,
      progress: item.progress
        ? { ...item.progress, label: `${item.progress.done} von ${item.progress.total} Abschnitten geschrieben` }
        : null,
    };
  }
  const days = item.deadlineDays;
  const fit = item.fit === null ? null : Math.round(item.fit * 8);
  return {
    title: item.company ? `Bewerbung bei ${item.company} starten` : "Bewerbung starten",
    sub,
    href: `/jobs/${item.jobId}`,
    action: "Loslegen",
    when:
      days !== null
        ? days === 0
          ? "Frist heute"
          : days === 1
            ? "Frist morgen"
            : `Frist in ${days} Tagen`
        : fit !== null
          ? `Passung ${fit}/8`
          : "",
    late: false,
    progress: null,
  };
}

/** Tomorrow, for "Auf morgen". */
export const tomorrow = (today: string) => addDays(today, 1);

/** "Wochenziel erreicht." or "Noch eine bis zum Ziel." */
export function weeklyLine(weekly: Pick<Weekly, "goal" | "count">): string {
  const left = weekly.goal - weekly.count;
  return left <= 0 ? "Wochenziel erreicht." : `Noch ${NUMBERS[left] ?? left} bis zum Ziel.`;
}

/** The chart's text for screen readers. */
export function weeklySummary(weekly: Weekly): string {
  const weeks = weekly.weeks.map((w) => `KW ${w.week}${w.current ? " (diese Woche)" : ""}: ${w.count}`).join(", ");
  return `Bewerbungen pro Woche: ${weeks}. Ziel: ${weekly.goal} pro Woche.`;
}

export type FeedKind = "mail" | "jobs" | "offline" | "tasks";

export interface FeedRow {
  kind: FeedKind;
  icon: "mail" | "sparkles" | "archive" | "circle-check";
  title: string;
  sub: string;
  strong: boolean;
  /** A row that leads somewhere ("Ansehen") instead of opening a review sheet ("Prüfen"). */
  href?: string;
}

const FIRM_UNKNOWN = "Firma unbekannt";
/** A feed item's company, or "Firma unbekannt". */
export const firm = (company: string) => company || FIRM_UNKNOWN;

/** The feed's rows in their fixed order: mail, jobs, offline, tasks. */
export function feedRows(feed: StartCards["feed"]): FeedRow[] {
  const rows: FeedRow[] = [];
  if (feed.followUp.length)
    rows.push({
      kind: "mail",
      icon: "mail",
      title: `${plural(feed.followUp.length, "Bewerbung", "Bewerbungen")} zum Nachfassen`,
      sub: [...new Set(feed.followUp.map((item) => firm(item.company)))].join(", "),
      strong: true,
    });
  if (feed.suggestions.count)
    rows.push({
      kind: "jobs",
      icon: "sparkles",
      title: plural(feed.suggestions.count, "neue passende Stelle", "neue passende Stellen"),
      sub: feed.suggestions.best
        ? `Am besten: ${feed.suggestions.best.company}, ${feed.suggestions.best.fit} von 8`
        : "Von deinen Suchagenten",
      strong: true,
      href: "/entdecken",
    });
  if (feed.offline.length)
    rows.push({
      kind: "offline",
      icon: "archive",
      title: `${plural(feed.offline.length, "Anzeige", "Anzeigen")} offline`,
      sub: `Archivieren, z. B. ${firm(feed.offline[0]!.company)}`,
      strong: false,
    });
  if (feed.tasks.ids.length)
    rows.push({
      kind: "tasks",
      icon: "circle-check",
      title: plural(feed.tasks.ids.length, "alte Aufgabe", "alte Aufgaben"),
      sub: "Gehören zu abgesagten oder archivierten Stellen",
      strong: true,
    });
  return rows;
}

export const STALE_REASONS = { withdrawn: "Zurückgezogen", rejected: "Absage", archived: "Archiviert" } as const;
