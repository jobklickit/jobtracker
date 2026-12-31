// Erfahrung and Ausbildung on the profile page: the two kinds' wording and how a row presents an entry.
import type { EducationEntry, ExperienceEntry } from "../../server/features/profile/queries.ts";

export type Kind = "experience" | "education";
export type Entry = ExperienceEntry | EducationEntry;

export const KINDS = {
  experience: {
    label: "Erfahrung",
    empty: "Noch keine Einträge. Praktika, Werkstudentenjobs und Nebenjobs zählen auch.",
    add: "Station hinzufügen",
    fields: [
      ["title", "Position", ""],
      ["company", "Firma", ""],
      ["start", "Von", ""],
      ["end", "Bis", "Leer lassen, wenn du noch dort bist."],
      ["location", "Ort", ""],
      ["description", "Aufgaben", ""],
    ],
  },
  education: {
    label: "Ausbildung",
    empty: "Noch keine Einträge. Schule, Ausbildung und Studium.",
    add: "Abschluss hinzufügen",
    fields: [
      ["degree", "Abschluss", ""],
      ["institution", "Schule oder Hochschule", ""],
      ["start", "Von", ""],
      ["end", "Bis", "Abschluss; leer lassen, wenn du noch dabei bist."],
      ["location", "Ort", ""],
      ["description", "Schwerpunkt, Note", ""],
    ],
  },
} as const;

/** "2025-08" → "08/25". */
const short = (month: string) => (month ? `${month.slice(5, 7)}/${month.slice(2, 4)}` : "");

/** A row's date range, heading and place; the page header reuses the latest degree's heading. */
export function describe(entry: Entry): { when: string; heading: string; meta: string } {
  const start = short(entry.start);
  const end = short(entry.end);
  const when = start && end ? `${start} – ${end}` : start ? `seit ${start}` : end;
  if ("company" in entry)
    return { when, heading: entry.title, meta: [entry.company, entry.location].filter(Boolean).join(", ") };
  return {
    when,
    heading: entry.degree || entry.institution,
    meta: [entry.degree ? entry.institution : "", entry.location].filter(Boolean).join(", "),
  };
}
