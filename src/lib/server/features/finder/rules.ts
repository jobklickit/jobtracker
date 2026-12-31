// Entdecken's rules without I/O: the AI's query cleaned for the job database, the filters
// as chips, hand-set filters and the commute folded in, card tags from a hit. Key order of the queries follows the
// old dicts, so stored query strings and links read the same.
import { normalized, uniqueTerms } from "./match.ts";
import { parseQs, pyUrlencode } from "../../integrations/http.ts";

/** Job-database search parameters (and the finder's own `commute` and `min_fit`), as sent and as hand-set filters. */
export type FinderQuery = Record<string, unknown>;

/** A filter of a search as a chip; `hand`: set by hand (ringed), else the AI's or the profile's (grey). */
export interface SearchFilter {
  key: string;
  label: string;
  value: string;
  hand?: boolean;
}

/** New suggestions per search, read from the job database's first page (its top 100). */
export const HITS_PER_SEARCH = 25;
/** The job database's page size; "Weitere laden" reads at most MORE_PAGES pages per click. */
export const JOBDATA_PAGE = 100;
export const MORE_PAGES = 3;
/** The latest dismissal reasons the AI reads. */
export const REASONS_FOR_AI = 20;
/** Dismissed suggestions listed in the archive. */
export const DISMISSED_SHOWN = 100;

/** German federal states by name; the job database takes them only as region codes, never as a place. */
export const REGIONS: Record<string, string> = {
  "baden-württemberg": "DE-BW",
  bayern: "DE-BY",
  berlin: "DE-BE",
  brandenburg: "DE-BB",
  bremen: "DE-HB",
  hamburg: "DE-HH",
  hessen: "DE-HE",
  "mecklenburg-vorpommern": "DE-MV",
  niedersachsen: "DE-NI",
  "nordrhein-westfalen": "DE-NW",
  nrw: "DE-NW",
  "rheinland-pfalz": "DE-RP",
  saarland: "DE-SL",
  sachsen: "DE-SN",
  "sachsen-anhalt": "DE-ST",
  "schleswig-holstein": "DE-SH",
  thüringen: "DE-TH",
};
/** Berlin, Hamburg and Bremen are cities too: as a place they stay a place. */
const CITY_STATES = new Set(["berlin", "hamburg", "bremen"]);

const isEmpty = (value: unknown) =>
  value === null ||
  value === undefined ||
  value === "" ||
  value === false ||
  value === 0 ||
  (Array.isArray(value) && value.length === 0);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : value ? [value] : []);
const strings = (value: unknown): string[] => list(value).map((v) => String(v));

interface Place {
  name: string;
  radius_km: number;
}

/**
 * The AI's query → the job database's parameters: a federal state named as the place becomes a
 * region, places become paired name/radius lists, unknown attribute and country codes are dropped (the job database
 * would refuse the whole search), empty values are left out for its defaults.
 */
export function toFilters(input: FinderQuery, attributeCodes: ReadonlySet<string>): FinderQuery {
  const query: FinderQuery = { ...input };
  const place = normalized(String(query.location || ""));
  if (place in REGIONS && !CITY_STATES.has(place)) {
    query.regions = [...list(query.regions), REGIONS[place]];
    query.location = "";
  }
  if (!query.location) delete query.radius_km;
  for (const [field, names, radii] of [
    ["more_places", "locations", "location_radii"],
    ["excluded_places", "excluded_locations", "excluded_location_radii"],
  ] as const) {
    const places = (list(query[field]) as Place[]).filter((p) => String(p.name).trim());
    delete query[field];
    query[names] = places.map((p) => String(p.name).trim());
    query[radii] = places.map((p) => p.radius_km);
  }
  const countries = strings(query.countries).map((c) => c.trim().toUpperCase());
  query.countries = countries.includes("ANY") ? ["ANY"] : countries.filter((c) => /^[A-Z]{2}$/.test(c));
  for (const field of ["attributes", "attributes_absent"])
    query[field] = strings(query[field]).filter((code) => attributeCodes.has(code));
  // Contract types are only ever stated, never denied: "absent" would leave nothing.
  query.attributes_absent = (query.attributes_absent as string[]).filter((code) => !code.startsWith("contract."));
  for (const field of ["required_text", "excluded_text", "companies", "excluded_companies"])
    query[field] = uniqueTerms(strings(query[field]).filter((v) => v.trim()));
  // Small models also put an excluded employer into the places; the job database can't find "Siemens" as a place.
  const companies = new Set((query.excluded_companies as string[]).map(normalized));
  const names = query.excluded_locations as string[];
  const radii = query.excluded_location_radii as unknown[];
  const kept = names.flatMap((name, i) => (companies.has(normalized(name)) ? [] : [i]));
  query.excluded_locations = kept.map((i) => names[i]);
  query.excluded_location_radii = kept.map((i) => radii[i]);
  return Object.fromEntries(
    Object.entries(query)
      .filter(([, v]) => !isEmpty(v))
      .map(([k, v]) => [k, v === true ? "true" : v]),
  );
}

export const LABELS: Record<string, string> = {
  q: "Suchtext",
  location: "Ort",
  radius_km: "Umkreis (km)",
  locations: "Auch in",
  excluded_locations: "Nicht in",
  regions: "Bundesländer",
  excluded_regions: "Ohne Bundesländer",
  countries: "Länder",
  include_remote_anywhere: "Auch remote von überall",
  required_text: "Muss im Titel stehen",
  excluded_text: "Nicht im Titel",
  companies: "Nur bei",
  excluded_companies: "Nicht bei",
  offer_types: "Angebotsart",
  remote_modes: "Arbeitsort",
  employment_types: "Arbeitszeit",
  entry_level: "Berufseinstieg",
  posted_days: "Veröffentlicht in den letzten Tagen",
  seen_days: "Zuletzt gesehen vor höchstens Tagen",
  salary_known: "Mit Gehaltsangabe",
  exclude_staffing: "Ohne Zeitarbeit",
  attributes: "Mit Merkmal",
  attributes_absent: "Ohne Merkmal",
  sort: "Sortierung",
};

export const VALUES: Record<string, string> = {
  job: "Job",
  ausbildung: "Ausbildung",
  dual: "Duales Studium",
  praktikum: "Praktikum",
  werkstudent: "Werkstudent",
  trainee: "Trainee",
  remote: "Remote",
  hybrid: "Hybrid",
  onsite: "Vor Ort",
  full_time: "Vollzeit",
  part_time: "Teilzeit",
  relevance: "Relevanz",
  newest: "Neueste zuerst",
  last_seen: "Neueste zuerst", // what paused agents saved before 2026-12-30
  salary_desc: "Höchstes Gehalt zuerst",
  ANY: "alle",
};

/** Python's `str.title()`: every run of letters starts upper-case, the rest lower-case. */
function pyTitle(text: string): string {
  return text.replace(/\p{L}+/gu, (word) => word[0]!.toUpperCase() + word.slice(1).toLowerCase());
}

const REGION_NAMES: Record<string, string> = Object.fromEntries(
  Object.entries(REGIONS)
    .filter(([name]) => name !== "nrw")
    .map(([name, code]) => [code, pyTitle(name)]),
);

/** A value as Python's `str()` writes it. */
const pyStr = (value: unknown) => (value === true ? "True" : value === false ? "False" : String(value));

/** The filters as sent, readable: one row per set filter in LABELS order (text scope and radii folded in). */
export function describe(query: FinderQuery, labels: Record<string, string>): SearchFilter[] {
  const rows: SearchFilter[] = [];
  for (const [key, label] of Object.entries(LABELS)) {
    let value = query[key];
    if (isEmpty(value)) continue;
    if (key === "locations" || key === "excluded_locations") {
      const radii = list(query[key.replace("locations", "location_radii")]);
      const names = list(value);
      value = names.slice(0, radii.length).map((name, i) => `${pyStr(name)} (${pyStr(radii[i])} km)`);
    } else if (key.startsWith("attributes")) value = list(value).map((code) => labels[String(code)] ?? code);
    else if (key === "regions" || key === "excluded_regions")
      value = list(value).map((code) => REGION_NAMES[String(code)] ?? code);
    else if (Array.isArray(value)) value = value.map((v) => VALUES[String(v)] ?? v);
    else value = VALUES[String(value)] ?? value;
    const text = value === "true" ? "ja" : Array.isArray(value) ? value.map(pyStr).join(", ") : pyStr(value);
    rows.push({ key, label, value: text });
  }
  return rows;
}

/** The job database's search parameters, as its website puts them in the URL; paging and selection left out. */
export const JOBDATA_LISTS = new Set([
  "locations",
  "location_radii",
  "excluded_locations",
  "excluded_location_radii",
  "regions",
  "excluded_regions",
  "countries",
  "required_text",
  "excluded_text",
  "companies",
  "excluded_companies",
  "offer_types",
  "remote_modes",
  "employment_types",
  "attributes",
  "attributes_absent",
]);
export const JOBDATA_SINGLES = new Set([
  "q",
  "location",
  "radius_km",
  "latitude",
  "longitude",
  "include_remote_anywhere",
  "exclude_location_mode",
  "located_only",
  "text_scope",
  "min_similarity",
  "entry_level",
  "posted_days",
  "seen_days",
  "salary_known",
  "sort",
  "exclude_staffing",
]);
export const PLACE_FIELDS = new Set([
  "location",
  "radius_km",
  "latitude",
  "longitude",
  "locations",
  "location_radii",
  "excluded_locations",
  "excluded_location_radii",
]);
const known = (key: string) => JOBDATA_LISTS.has(key) || JOBDATA_SINGLES.has(key);

/** The filters of a job-database search ("q=…&locations=…") as parameters; the job database validates values. */
export function fromJobdata(search: string): FinderQuery {
  const params = parseQs(search.slice(0, 4000).replace(/^\?+/, ""));
  return Object.fromEntries(
    Object.entries(params)
      .filter(([key]) => known(key))
      .map(([key, values]) => [key, JOBDATA_LISTS.has(key) ? values : values.at(-1)]),
  );
}

/** Only the job database's own parameters of a query (a page may send anything). */
export function jobdataParams(query: FinderQuery): FinderQuery {
  return Object.fromEntries(Object.entries(query).filter(([key]) => known(key)));
}

/** The same search on the job database's website, to refine it there; its button sends it back as `?suche=`. */
export function jobdataUrl(base: string, query: FinderQuery): string {
  return `${base}/?${pyUrlencode(query)}`;
}

/** Driving minutes → the radius around home that stands in for them (~60 km/h door to door). */
export const COMMUTE_KM: Record<string, number> = { "30": 25, "45": 35, "60": 50, "90": 80 };
/** The finder's own hand-set values beside the job-database parameters. */
const HAND_EXTRA = new Set(["commute", "min_fit"]);
export const INVALID = "Ungültige Angabe.";

/** Python's `int()` of a page's value; `null` where Python raises. */
export function pyInt(value: unknown): number | null {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number") return Number.isFinite(value) ? Math.trunc(value) : null;
  if (typeof value === "string" && /^\s*[+-]?\d+(_\d+)*\s*$/.test(value)) return Number(value.replaceAll("_", ""));
  return null;
}

/**
 * The hand-set filters a page sends (`{"remote_modes": ["remote"], "commute": "45", "min_fit": 5}`), cleaned.
 * Returns null for an invalid commute or Passung ("Ungültige Angabe.").
 */
export function handOf(data: unknown): FinderQuery | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return {};
  const entries = Object.entries(data as Record<string, unknown>);
  const params = fromJobdata(pyUrlencode(Object.fromEntries(entries.filter(([k]) => !HAND_EXTRA.has(k)))));
  const raw = data as Record<string, unknown>;
  const commute = raw.commute ? pyStr(raw.commute) : "";
  const minFit = raw.min_fit ? pyInt(raw.min_fit) : 0;
  if (minFit === null || (commute && !(commute in COMMUTE_KM)) || minFit < 0 || minFit > 8) return null;
  return { ...params, ...(commute ? { commute } : {}), ...(minFit ? { min_fit: minFit } : {}) };
}

/** A search's parameters with the commute folded in as a radius. */
export function commuteParams(params: FinderQuery, commute: string, city: string): FinderQuery {
  if (!commute) return params;
  let out = { ...params };
  if (commute === "remote") {
    out = Object.fromEntries(Object.entries(out).filter(([k]) => !PLACE_FIELDS.has(k) || k.startsWith("excluded_")));
    out.remote_modes = ["remote"];
    return out;
  }
  const km = String(COMMUTE_KM[commute]);
  if (!out.location && isEmpty(out.locations) && city) out.location = city;
  if (out.location) out.radius_km = km;
  if (!isEmpty(out.locations)) out.location_radii = list(out.locations).map(() => km);
  return out;
}

/** The search with the hand-set filters on top: each replaces the AI's value of its parameter (a hand-set place
 *  takes the AI's places along), then the commute folds in. */
export function withHand(query: FinderQuery, hand: FinderQuery, city: string): FinderQuery {
  const params = Object.fromEntries(Object.entries(hand).filter(([k]) => !HAND_EXTRA.has(k)));
  const placed = Object.keys(params).some((k) => PLACE_FIELDS.has(k));
  const rest = Object.fromEntries(
    Object.entries(query).filter(([k]) => !(k in params) && !(placed && PLACE_FIELDS.has(k))),
  );
  return commuteParams({ ...rest, ...params }, String(hand.commute ?? ""), city);
}

/** An agent's hit against its hand-set work model, offer type and hours. A hit that doesn't say passes. */
export function handOk(hit: Record<string, unknown>, hand: FinderQuery): boolean {
  const checks: [string, unknown[]][] = [
    ["remote_modes", [hit.remote_type]],
    ["offer_types", [hit.offer_type]],
    ["employment_types", list(hit.employment_type)],
  ];
  for (const [key, values] of checks) {
    const wanted = new Set(list(hand[key]));
    const stated = values.filter(Boolean);
    if (wanted.size && stated.length && !stated.some((v) => wanted.has(v))) return false;
  }
  return true;
}

/** The filters as chips, each marked hand-set or not; a hand-set commute shows as itself instead of its radius,
 *  `min_fit` as "ab N/8" (`fit` false: the agent sheet has its own "Melden ab Passung"). */
export function chips(
  query: FinderQuery,
  labels: Record<string, string>,
  hand: FinderQuery,
  fit = true,
): SearchFilter[] {
  const rows = describe(query, labels)
    .filter((row) => !(hand.commute && row.key === "radius_km"))
    .map((row) => ({ ...row, hand: row.key in hand }));
  if (hand.commute)
    rows.push({ key: "commute", label: "Pendelzeit", value: `bis ${pyStr(hand.commute)} Min.`, hand: true });
  if (fit && hand.min_fit)
    rows.push({ key: "min_fit", label: "Passung", value: `ab ${pyStr(hand.min_fit)}/8`, hand: true });
  return rows;
}

const PERIODS: Record<string, string> = {
  year: "Jahr",
  yearly: "Jahr",
  annual: "Jahr",
  month: "Monat",
  monthly: "Monat",
  hour: "Std.",
  hourly: "Std.",
  day: "Tag",
  week: "Woche",
};

/** A hit the job database sent that Python could not have read (a TypeError or ValueError in the old code). */
export class BadHit extends Error {
  constructor(what: string) {
    super(`bad hit: ${what}`);
    this.name = "BadHit";
  }
}

/** Python's `float()` of a hit's value. */
function pyFloat(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value.trim()))) return Number(value.trim());
  throw new BadHit("number expected");
}

/** Python's `f"{value:,.0f}"` with dots: round half to even, thousands grouped. */
function amount(value: unknown): string {
  const x = pyFloat(value);
  let rounded = Math.round(x);
  if (Math.abs(x % 1) === 0.5) rounded = 2 * Math.round(x / 2);
  const sign = rounded < 0 ? "-" : "";
  return sign + String(Math.abs(rounded)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/** Like the job database's own salary label: "45.000–60.000 € / Jahr", "ab 3.000 € / Monat". */
export function salaryLabel(hit: Record<string, unknown>): string {
  const low = hit.salary_min == null ? null : pyFloat(hit.salary_min) || null;
  const high = hit.salary_max == null ? null : pyFloat(hit.salary_max) || null;
  if (low === null && high === null) return "";
  let text: string;
  if (low !== null && high !== null) text = low === high ? amount(low) : `${amount(low)}–${amount(high)}`;
  else text = low !== null ? `ab ${amount(low)}` : `bis ${amount(high)}`;
  const currencyCode = hit.salary_currency;
  const currency = currencyCode === "EUR" ? "€" : currencyCode ? pyStr(currencyCode) : "";
  const period = PERIODS[pyStr(hit.salary_period || "").toLowerCase()];
  return [text, currency, period ? `/ ${period}` : ""].filter(Boolean).join(" ");
}

/** "2026-10-12" → "12.10.2026"; a malformed date is a bad hit, as in Python. */
function germanDate(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const date = match ? new Date(Date.UTC(+match[1]!, +match[2]! - 1, +match[3]!)) : null;
  if (!match || !date || date.getUTCDate() !== +match[3]!) throw new BadHit("posted_at");
  return `${match[3]}.${match[2]}.${match[1]}`;
}

/** What the card shows besides the snippet, only as stated by the ad (no guesses). */
export function jobTags(hit: Record<string, unknown>): string[] {
  const tags: string[] = [];
  const salary = salaryLabel(hit);
  if (salary) tags.push(salary);
  for (const v of [hit.remote_type, ...list(hit.employment_type), hit.offer_type])
    if (typeof v === "string" && v in VALUES && v !== "job") tags.push(VALUES[v]!);
  if (hit.entry_level) tags.push("Berufseinstieg");
  if (hit.is_staffing_agency) tags.push("Personalvermittlung");
  const postedAt = hit.posted_at || "";
  if (typeof postedAt !== "string") throw new BadHit("posted_at");
  const posted = postedAt.slice(0, 10);
  if (posted) tags.push(`Veröffentlicht ${germanDate(posted)}`);
  return tags;
}

/** The hit's publication time, or null when it has none or none Python could read. */
export function postedAt(hit: Record<string, unknown>): Date | null {
  const text = pyStr(hit.posted_at || "").replace("Z", "+00:00");
  if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?([+-]\d{2}:\d{2})?)?$/.test(text)) return null;
  const iso = (text.length === 10 ? `${text}T00:00:00` : text).replace(" ", "T");
  // A time without an offset is Berlin time.
  const date = /[+-]\d{2}:\d{2}$/.test(iso) ? new Date(iso) : berlinWallTime(new Date(`${iso}Z`));
  return Number.isNaN(date.getTime()) ? null : date;
}

/** The instant whose Europe/Berlin wall-clock time is `wall`'s UTC time. */
function berlinWallTime(wall: Date): Date {
  if (Number.isNaN(wall.getTime())) return wall;
  const offset = (at: Date) => {
    const local = new Date(at.toLocaleString("en-US", { timeZone: "Europe/Berlin" }));
    const utc = new Date(at.toLocaleString("en-US", { timeZone: "UTC" }));
    return local.getTime() - utc.getTime();
  };
  const guess = new Date(wall.getTime() - offset(wall));
  return new Date(wall.getTime() - offset(guess));
}

/** The search's words with the user's refinements, for the AI's query builder. */
export function refinedWish(wish: string, said: string[]): string {
  return [wish || "Stellen, die zu meinem Profil passen.", ...said.map((x) => `Außerdem: ${x}`)]
    .join("\n")
    .slice(-1000);
}

// ---- Saved searches ----

export const EVERY: Record<number, string> = { 24: "täglich", 168: "wöchentlich" };
export const NOTIFY = ["instant", "daily", "weekly", "app"] as const;
export type WatchNotify = (typeof NOTIFY)[number];
export const AGENT_LIMIT = "Höchstens 5 Suchagenten. Lösch einen, um einen neuen anzulegen.";
export const AGENT_GONE = "Diesen Suchagenten gibt es nicht mehr.";
export const AGENT_REFUSED = "Der Suchagent hat die Suche nicht angenommen.";
export const AGENT_NEEDS_SEARCH = "Sag in eigenen Worten, was der Suchagent suchen soll, oder such erst.";
export const AGENTS_OFF = "Suchagenten sind hier nicht eingerichtet.";
export const AGENT_DOWN = "Der Suchagent ist gerade nicht erreichbar. Bitte später erneut versuchen.";

/** "täglich", "wöchentlich", else "alle N Std.". */
export const every = (hours: number) => EVERY[hours] ?? `alle ${hours} Std.`;

export interface AgentChoice {
  minFit: number;
  commute: string;
  notify: WatchNotify;
  hand: FinderQuery;
}

/**
 * The agent sheet's "Melden ab Passung", hand-set filters (with the commute) and "Benachrichtigen"; a field not sent
 * keeps the record's. Null: "Ungültige Angabe.".
 */
export function agentChoice(data: Record<string, unknown>, record?: AgentChoice): AgentChoice | null {
  const minFit = pyInt("min_fit" in data ? data.min_fit : (record?.minFit ?? 0));
  const chosen = {
    minFit: minFit ?? -1,
    commute: "commute" in data ? pyStr(data.commute) : (record?.commute ?? ""),
    notify: ("notify" in data ? pyStr(data.notify) : (record?.notify ?? "app")) as WatchNotify,
    hand: record?.hand ?? {},
  };
  if (minFit === null) return null;
  if ("hand" in data) {
    const hand = handOf(data.hand);
    if (hand === null) return null;
    chosen.commute = String(hand.commute ?? "");
    delete hand.commute;
    delete hand.min_fit; // the sheet's own "Melden ab Passung" decides
    chosen.hand = hand;
  }
  if (
    chosen.minFit < 0 ||
    chosen.minFit > 8 ||
    !(chosen.commute === "" || chosen.commute === "remote" || chosen.commute in COMMUTE_KM) ||
    !NOTIFY.includes(chosen.notify)
  )
    return null;
  return chosen;
}

/** An agent's hand-set filters as the sheet edits them: its parameters and its commute (an old "remote" commute is
 *  the work model Remote). */
export function handShown(record: { hand: FinderQuery; commute: string }): FinderQuery {
  const hand = { ...record.hand };
  if (record.commute === "remote") hand.remote_modes = ["remote"];
  else if (record.commute) hand.commute = record.commute;
  return hand;
}
