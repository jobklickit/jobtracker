// How a finder suggestion reads: its skill match against
// the profile, its verdict, when it went online, its facts. Pure functions over the page data.
import type { FinderJob, OpenSuggestion } from "#lib/server/features/finder/queries.ts";

export { initials } from "../jobs/present.ts";

type Checked = Pick<OpenSuggestion, "check">;

/** Skills the check could decide on (those the profile has plus those it lacks). */
export const checked = (job: Checked) => (job.check ? job.check.have.length + job.check.missing.length : 0);
export const share = (job: Checked) => (checked(job) ? (job.check?.have.length ?? 0) / checked(job) : 0);
/** From 5 of 8 on: the lime score. */
export const good = (job: Checked) => share(job) >= 5 / 8;
export function verdict(job: Checked): string {
  if (good(job)) return "Passt gut zu dir";
  return share(job) >= 0.5 ? "Passt teilweise" : "Passt eher nicht";
}
/** Sorts "Beste Passung zuerst": the share, pulled to the middle when few skills were found (1/1 is no 8/8). */
export const byFit = (a: Checked, b: Checked) => rank(b) - rank(a);
const rank = (job: Checked) => ((job.check?.have.length ?? 0) + 1) / (checked(job) + 2);
/** "Fehlt: SQL, Docker und 3 weitere", "" when nothing does. */
export function missing(check: NonNullable<Checked["check"]>): string {
  const names = check.missing.slice(0, 2).join(", ");
  const more = check.missing.length - 2;
  return names && `Fehlt: ${names}${more > 0 ? ` und ${more} weitere` : ""}`;
}

/** Berlin's calendar day of a time ("YYYY-MM-DD"), the same on the server and in the browser. */
const berlinDay = (value: Date) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Berlin",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(value);

const POSTED = "Veröffentlicht ";

/** When the ad went online ("YYYY-MM-DD"): the job database's posted_at, or the "Veröffentlicht …" tag. */
export function postedOn(job: Pick<FinderJob, "postedAt" | "tags">): string {
  if (job.postedAt) return berlinDay(new Date(job.postedAt));
  const [, d, m, y] = job.tags?.find((tag) => tag.startsWith(POSTED))?.match(/(\d{2})\.(\d{2})\.(\d{4})/) ?? [];
  return y ? `${y}-${m}-${d}` : "";
}
export const facts = (job: Pick<FinderJob, "tags">) => (job.tags || []).filter((tag) => !tag.startsWith(POSTED));

/** Whole days from one calendar day ("YYYY-MM-DD") to another. */
function daysBefore(value: string, today: string): number {
  return Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${value}T12:00:00Z`)) / 86_400_000);
}

/** How long ago an ad went online: "heute", "gestern", "vor 5 Tagen", "vor 3 Wochen", "vor 2 Monaten". */
export function daysAgo(value: string, today: string): string {
  const days = daysBefore(value, today);
  if (days <= 0) return "heute";
  if (days === 1) return "gestern";
  if (days < 14) return `vor ${days} Tagen`;
  if (days < 60) return `vor ${Math.floor(days / 7)} Wochen`;
  if (days < 365) return `vor ${Math.floor(days / 30)} Monaten`;
  return "vor über einem Jahr";
}

/** "12.10.2026" for a calendar day. */
export const formatDay = (value: string) => {
  const [y, m, d] = value.split("-");
  return `${d}.${m}.${y}`;
};
