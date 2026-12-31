// German labels of the profile's values.
// The server sends values and keys; these name them.
import { COMMUTE_MINUTES, SEARCH_RADII } from "../schemas/profile.ts";
import { COMMUTE_MODE_LABELS } from "./job-page.ts";

export const SKILL_GROUP_LABELS: Record<string, string> = {
  programmierung: "Programmierung",
  methoden: "Methoden",
  tools: "Tools",
  sprachen: "Sprachen",
  weitere: "Weitere",
};

/** The levels a group offers, in menu order. */
export const SKILL_LEVEL_CHOICES = [
  { value: "grundlagen", label: "Grundlagen" },
  { value: "gut", label: "Gut" },
  { value: "sehr_gut", label: "Sehr gut" },
] as const;
export const LANGUAGE_LEVEL_CHOICES = [
  ...["A1", "A2", "B1", "B2", "C1", "C2"].map((label) => ({ value: label.toLowerCase(), label })),
  { value: "muttersprache", label: "Muttersprache" },
] as const;

export const levelChoices = (group: string) => (group === "sprachen" ? LANGUAGE_LEVEL_CHOICES : SKILL_LEVEL_CHOICES);

export const LEVEL_LABELS: Record<string, string> = Object.fromEntries(
  [...SKILL_LEVEL_CHOICES, ...LANGUAGE_LEVEL_CHOICES].map((choice) => [choice.value, choice.label]),
);

/** A completeness gap: title, why it matters, the button and where it jumps to. */
export const GAPS: Record<string, { title: string; hint: string; action: string; target: string }> = {
  cv: {
    title: "Kein Lebenslauf",
    hint: "Daraus lassen sich Erfahrung und Skills auslesen",
    action: "Hochladen",
    target: "cv",
  },
  address: { title: "Adresse fehlt", hint: "Ohne sie keine Pendelzeiten", action: "Ergänzen", target: "details" },
  skills: { title: "Keine Skills", hint: "Die Grundlage für die Passung", action: "Ergänzen", target: "skills" },
  experience: {
    title: "Keine Berufserfahrung",
    hint: "Praktika und Nebenjobs zählen auch",
    action: "Ergänzen",
    target: "experience",
  },
  name: { title: "Name fehlt", hint: "Steht auf jeder Bewerbung", action: "Ergänzen", target: "details" },
  education: {
    title: "Keine Ausbildung",
    hint: "Schule, Ausbildung oder Studium",
    action: "Ergänzen",
    target: "education",
  },
  phone: { title: "Telefon fehlt", hint: "Für Rückfragen von Arbeitgebern", action: "Ergänzen", target: "details" },
  website: {
    title: "LinkedIn oder Portfolio fehlt",
    hint: "Wird in Bewerbungen oft abgefragt",
    action: "Ergänzen",
    target: "details",
  },
  wishes: { title: "Keine Suchwünsche", hint: "Damit Vorschläge zu dir passen", action: "Festlegen", target: "suche" },
  duplicates: { title: "", hint: "Zusammenführen für eine sauberere Passung", action: "Ansehen", target: "skills" },
};

export function gapTitle(gap: { key: string; count?: number }): string {
  if (gap.key !== "duplicates") return GAPS[gap.key]?.title ?? gap.key;
  return gap.count === 1 ? "1 doppelter Skill" : `${gap.count} doppelte Skills`;
}

export const WORK_MODE_PREFERENCE_LABELS: Record<string, string> = {
  "": "Egal",
  hybrid: "Hybrid bevorzugt",
  remote: "Nur Remote",
  onsite: "Vor Ort",
};

/** The Suchwünsche' segmented choices ("Ort und Pendeln"). */
export const WISH_CHOICES = {
  maxCommuteMinutes: [
    { value: "", label: "Keine Grenze" },
    ...COMMUTE_MINUTES.map((m) => ({ value: String(m), label: `${m} Min.` })),
  ],
  commuteMode: [
    { value: "", label: "Keine Angabe" },
    ...["transit", "bike", "car", "walk"].map((value) => ({ value, label: COMMUTE_MODE_LABELS[value] ?? value })),
  ],
  workModePreference: Object.entries(WORK_MODE_PREFERENCE_LABELS).map(([value, label]) => ({ value, label })),
  searchRadiusKm: [
    { value: "", label: "Keine Angabe" },
    ...SEARCH_RADII.map((km) => ({ value: String(km), label: `${km} km` })),
  ],
};
