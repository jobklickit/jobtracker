// The hand-set filters (the finder's "Filter" menu, the agent sheet) and a search's chips (old
// components/jobs/FilterChips.svelte module): the job database's params, plus commute (minutes, a radius around
// home on the server) and min_fit (of 8). The server's rules: features/finder/rules.ts handOf / withHand.
import type { FinderQuery as Query, SearchFilter } from "#lib/server/features/finder/rules.ts";

export type { Query, SearchFilter };

// A filter's companions go with it: the radii and coordinates of its places.
const COMPANIONS: Record<string, string[]> = {
  location: ["radius_km", "latitude", "longitude"],
  locations: ["location_radii"],
  excluded_locations: ["excluded_location_radii"],
};

/** The query without one filter and its companions. */
export function without(query: Query, key: string): Query {
  const next = { ...query };
  for (const gone of [key, ...(COMPANIONS[key] || [])]) delete next[gone];
  return next;
}

// The groups and their words are those of the public job search (jobdata/frontend/src/lib/choices.ts), then the two
// only the profile makes possible.
type Option = { key: string; value: string; label: string };
export interface Group {
  label: string;
  /** One choice (another replaces it), else several. */
  one: boolean;
  options: Option[];
}
const option = (key: string, value: string, label: string): Option => ({ key, value, label });
export const GROUPS: Group[] = [
  {
    label: "Arbeitsmodell",
    one: false,
    options: [
      option("remote_modes", "remote", "Remote"),
      option("remote_modes", "hybrid", "Hybrid"),
      option("remote_modes", "onsite", "Vor Ort"),
    ],
  },
  {
    label: "Anstellung",
    one: false,
    options: [
      option("employment_types", "full_time", "Vollzeit"),
      option("employment_types", "part_time", "Teilzeit"),
      option("attributes", "hours.minijob", "Minijob"),
      option("offer_types", "ausbildung", "Ausbildung"),
      option("offer_types", "dual", "Duales Studium"),
      option("offer_types", "praktikum", "Praktikum"),
      option("offer_types", "werkstudent", "Werkstudent"),
      option("offer_types", "trainee", "Trainee"),
    ],
  },
  {
    label: "Voraussetzungen und Gehalt",
    one: false,
    options: [
      option("attributes_absent", "education.university", "Ohne Studium möglich"),
      option("attributes", "extra.career_changer", "Quereinstieg möglich"),
      option("entry_level", "true", "Berufseinstieg"),
      option("salary_known", "true", "Nur mit Gehaltsangabe"),
      option("exclude_staffing", "true", "Ohne Personaldienstleister"),
    ],
  },
  {
    label: "Veröffentlicht",
    one: true,
    options: [
      option("posted_days", "1", "Heute"),
      option("posted_days", "3", "3 Tage"),
      option("posted_days", "7", "7 Tage"),
    ],
  },
  {
    label: "Pendelzeit",
    one: true,
    options: ["30", "45", "60", "90"].map((m) => option("commute", m, `bis ${m} Min.`)),
  },
  { label: "Passung", one: true, options: ["5", "6"].map((n) => option("min_fit", n, `ab ${n}/8`)) },
];
const SCALAR = new Set(["commute", "min_fit", "entry_level", "salary_known", "exclude_staffing", "posted_days"]);
const values = (hand: Query, key: string): string[] => {
  const value = hand[key];
  return value === undefined ? [] : Array.isArray(value) ? value.map(String) : [String(value)];
};
export const isOn = (hand: Query, { key, value }: Option) => values(hand, key).includes(value);

/** The hand-set filters with one option switched. */
export function toggled(hand: Query, group: Group, choice: Option): Query {
  const { key, value } = choice;
  const next = { ...hand };
  const rest = isOn(hand, choice)
    ? values(hand, key).filter((v) => v !== value)
    : group.one
      ? [value]
      : [...values(hand, key), value];
  if (!rest.length) delete next[key];
  else next[key] = SCALAR.has(key) ? (key === "min_fit" ? Number(rest[0]) : rest[0]) : rest;
  return next;
}

const OPTIONS = GROUPS.flatMap((group) => group.options);
/** The menu has an option for every hand-set value of `key`; else (from the job database's website) the row stays. */
const covered = (hand: Query, key: string) =>
  values(hand, key).every((value) => OPTIONS.some((o) => o.key === key && o.value === value));

/**
 * The chips of a search: its own filters (the server's rows), then the hand-set ones in the menu's order, built from
 * `hand` so a switched option shows at once. Hand-set rows the menu doesn't know (a search from the job database's
 * website) stay as the server described them. fit=false: the agent sheet asks for Passung itself.
 */
export function chipsOf(rows: SearchFilter[], hand: Query, fit = true): SearchFilter[] {
  const shown = rows
    .filter((row) => {
      if (row.key === "commute" || row.key === "min_fit") return false; // the menu's own
      if (row.key === "radius_km" && hand.commute) return false; // the commute became this radius
      if (row.key in hand) return !covered(hand, row.key);
      return !row.hand; // the AI's; one set by hand and dropped since is gone
    })
    // An exclusion reads as one ("ohne Consulting"), not as a wish.
    .map((row) => ({
      ...row,
      value: row.key.startsWith("excluded_") ? `ohne ${row.value}` : row.value,
      hand: row.key in hand,
    }));
  const menu = GROUPS.flatMap((group) =>
    group.options
      .filter((o) => isOn(hand, o) && covered(hand, o.key) && (fit || o.key !== "min_fit"))
      .map((o) => ({ key: `${o.key}=${o.value}`, label: group.label, value: o.label, hand: true })),
  );
  return [...shown, ...menu];
}

/** The hand-set filters without a chip of chipsOf(): "key=value" drops one option, a plain key the whole param. */
export function dropHand(hand: Query, chipKey: string): Query {
  const [key = "", value] = chipKey.split("=");
  if (value === undefined) {
    const next = { ...hand };
    delete next[key];
    return next;
  }
  const group = GROUPS.find((g) => g.options.some((o) => o.key === key && o.value === value));
  return group ? toggled(hand, group, option(key, value, "")) : hand;
}

/** A query as URL parameters (lists repeat their name). */
export function asParams(query: Query): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query))
    for (const item of Array.isArray(value) ? value : [value]) params.append(name, String(item));
  return params.toString();
}

/** A search URL's (or query string's) filters; repeated names become lists. */
export function queryOf(url: string, lists = false): Query {
  const query: Query = {};
  const part = url.includes("?") ? (url.split("?")[1] ?? "") : url;
  for (const [name, value] of new URLSearchParams(part)) {
    const old = query[name];
    query[name] =
      old === undefined
        ? lists
          ? [value]
          : value
        : [...(Array.isArray(old) ? old.map(String) : [String(old)]), value];
  }
  return query;
}
