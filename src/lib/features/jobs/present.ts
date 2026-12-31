// How the job page shows its data: the header's fact pills, initials, dates, durations, a contact's label and phone
// link, and the route links.
// Pure functions over the page data, so the server sends values only (brief rule 5).
import type { IconName } from "../../ui/icons.ts";
import { COMMUTE_MODE_LABELS, EMPLOYMENT_LABELS, WORK_MODE_LABELS } from "../../copy/job-page.ts";
import type { JobPage, PageContact } from "../../server/features/jobs/page.ts";

export interface Fact {
  kind: "Standort" | "Arbeitsmodell" | "Umfang" | "Befristung" | "Gehalt";
  label: string;
  /** The pill's tooltip: where the fact comes from. */
  source: string;
  icon: IconName;
  url?: string;
  external?: boolean;
}

const WORK_MODE_ICONS: Record<string, IconName> = { remote: "house", hybrid: "blend", onsite: "building-2" };

export function googlePlace(query: string): string {
  return `https://www.google.com/maps/search/?${new URLSearchParams({ api: "1", query })}`;
}

const amount = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 });

/** The pills beside the company, in the header's order: Standort, Arbeitsmodell, Umfang, Befristung, Gehalt. */
export function facts(job: Pick<JobPage, "location" | "workMode" | "listing" | "position" | "place">): Fact[] {
  const list: Fact[] = [];
  const listing = job.listing;
  if (job.location) {
    // The page shows its own map once the place is geocoded; until then Google Maps.
    const onPage = job.position !== null;
    list.push({
      kind: "Standort",
      icon: "map-pin",
      label: job.location,
      source: "Stellenort",
      url: onPage ? "#anfahrt" : googlePlace(job.place),
      external: !onPage,
    });
  }
  const workMode = job.workMode || (listing?.remoteType ?? "").toLowerCase();
  if (WORK_MODE_ICONS[workMode])
    list.push({
      kind: "Arbeitsmodell",
      icon: WORK_MODE_ICONS[workMode],
      label: WORK_MODE_LABELS[workMode] ?? workMode,
      source: job.workMode ? "Von dir" : "Aus Anzeige",
    });
  const term = listing?.contractTerm ?? "";
  for (const value of listing?.employmentTypes ?? []) {
    const code = value.toUpperCase().replace(/[\s-]+/g, "_");
    // The term pill says it more precisely.
    if (term && code === "TEMPORARY") continue;
    list.push({
      kind: "Umfang",
      icon: "briefcase-business",
      label: EMPLOYMENT_LABELS[code] ?? value,
      source: "Aus Anzeige",
    });
  }
  if (term)
    // Older analyses stored "Befristet · 1 Jahr".
    list.push({
      kind: "Befristung",
      icon: "calendar-clock",
      label: term.replaceAll(" · ", ", "),
      source: "Aus Anzeige",
    });
  const low = listing?.salaryMin || null;
  const high = listing?.salaryMax || null;
  if (low || high) {
    const range =
      low && high
        ? `${amount.format(low)}–${amount.format(high)}`
        : low
          ? `ab ${amount.format(low)}`
          : `bis ${amount.format(high!)}`;
    list.push({
      kind: "Gehalt",
      icon: "banknote",
      label: `${range} ${listing?.salaryCurrency ?? ""}`.trim(),
      source: "Aus Anzeige",
    });
  }
  return list;
}

export { initials } from "./initials.ts";

const dayMonth = new Intl.DateTimeFormat("de-DE", { day: "numeric", month: "long", timeZone: "Europe/Berlin" });

/** "6. Dezember" from "YYYY-MM-DD". */
export function formatDayMonthLong(value: string | null | undefined): string {
  return value ? dayMonth.format(new Date(value.length === 10 ? `${value}T12:00:00Z` : value)) : "";
}

/** "19 Min.", "1 Std. 5 Min.", "2 Std.". */
export function duration(minutes: number): string {
  return minutes >= 60
    ? `${Math.floor(minutes / 60)} Std. ${minutes % 60 ? `${minutes % 60} Min.` : ""}`.trim()
    : `${minutes} Min.`;
}

/** "Frau Ada Lovelace". */
export function contactLabel(contact: Pick<PageContact, "salutation" | "name">): string {
  return [contact.salutation, contact.name].filter(Boolean).join(" ");
}

/** `tel:` with the digits only (a leading + kept); empty when the number has no digits. */
export function phoneHref(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return digits ? `tel:${phone.trimStart().startsWith("+") ? "+" : ""}${digits}` : "";
}

export interface Route {
  key: "transit" | "bike" | "car" | "walk";
  label: string;
  provider: "Google Maps" | "OpenStreetMap";
  url: string;
}

function googleDirections(origin: string, destination: string, mode: string): string {
  const params = new URLSearchParams({ api: "1", destination, travelmode: mode });
  if (origin) params.set("origin", origin);
  return `https://www.google.com/maps/dir/?${params}`;
}

function osmDirections(origin: { lat: number; lon: number } | null, to: { lat: number; lon: number }, engine: string) {
  if (!origin) return `https://www.openstreetmap.org/?mlat=${to.lat}&mlon=${to.lon}#map=15/${to.lat}/${to.lon}`;
  const route = encodeURIComponent(`${origin.lat},${origin.lon};${to.lat},${to.lon}`)
    .replace(/%2C/g, ",")
    .replace(/%3B/g, ";");
  return `https://www.openstreetmap.org/directions?engine=${engine}&route=${route}`;
}

/**
 * Route links from home to the job: Google Maps for transit and
 * car, OpenStreetMap for bike and walking. Without a home Google starts at the device's position and OpenStreetMap
 * shows only the place. None until the job has a position.
 */
export function routes(job: Pick<JobPage, "position" | "place" | "home">): Route[] {
  const position = job.position;
  if (!position) return [];
  const home = job.home.lat !== null && job.home.lon !== null ? { lat: job.home.lat, lon: job.home.lon } : null;
  const place = job.place || `${position.lat},${position.lon}`;
  const google = (mode: string) => googleDirections(job.home.address, place, mode);
  const osm = (engine: string) => osmDirections(home, position, engine);
  return [
    { key: "transit", label: COMMUTE_MODE_LABELS.transit!, provider: "Google Maps", url: google("transit") },
    { key: "bike", label: COMMUTE_MODE_LABELS.bike!, provider: "OpenStreetMap", url: osm("fossgis_osrm_bike") },
    { key: "car", label: COMMUTE_MODE_LABELS.car!, provider: "Google Maps", url: google("driving") },
    { key: "walk", label: COMMUTE_MODE_LABELS.walk!, provider: "OpenStreetMap", url: osm("fossgis_osrm_foot") },
  ];
}
