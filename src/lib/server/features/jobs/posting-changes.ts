import { findJobPosting, plainText } from "./parser.ts";
import { normalizedText } from "../../../ui/text-changes.ts";

const fields = {
  title: "Titel",
  validThrough: "Bewerbungsfrist",
  baseSalary: "Gehalt",
  jobLocationType: "Arbeitsmodell",
  jobLocation: "Arbeitsort",
  employmentType: "Vertragsart",
  experienceRequirements: "Berufserfahrung",
  qualifications: "Qualifikationen",
  skills: "Kenntnisse",
  responsibilities: "Aufgaben",
  description: "Beschreibung",
};

function comparable(value: unknown): string {
  if (typeof value === "string") return normalizedText(plainText(value));
  if (value && typeof value === "object")
    return JSON.stringify(value, (_, item: unknown) => {
      if (typeof item === "string") return normalizedText(plainText(item));
      if (item && typeof item === "object" && !Array.isArray(item))
        return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)));
      return item;
    });
  return String(value ?? "");
}

/** Only compare recognizable postings. A different requisition may have reused the URL. */
export function postingChanges(previous: unknown, current: unknown): string[] {
  const before = findJobPosting(previous);
  const after = findJobPosting(current);
  if (!before || !after || !comparable(before.description) || !comparable(after.description)) return [];
  for (const key of ["identifier", "hiringOrganization"]) {
    if (comparable(before[key]) !== comparable(after[key])) return [];
  }
  if (!comparable(before.identifier) && comparable(before.title) !== comparable(after.title)) return [];
  return Object.entries(fields).flatMap(([key, label]) => {
    const old = comparable(before[key]);
    const next = comparable(after[key]);
    if (old === next) return [];
    if (!old) return [label + " hinzugefügt"];
    if (!next) return [label + " entfernt"];
    if (typeof before[key] === "string" && typeof after[key] === "string" && old.length + next.length <= 140)
      return [label + " · " + old + " → " + next];
    return [label + " geändert"];
  });
}
