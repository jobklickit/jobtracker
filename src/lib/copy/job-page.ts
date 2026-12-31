// German labels of the job page's values.
// The server sends the values; these name them.

/** The rail's four steps. The list calls a saved, not yet submitted job "Gemerkt" (Start uses the same names). */
export const STEP_LABELS = ["Gemerkt", "Beworben", "Gespräch", "Angebot"] as const;

export const WORK_MODE_LABELS: Record<string, string> = {
  "": "Aus Anzeige übernehmen",
  remote: "Remote",
  hybrid: "Hybrid",
  onsite: "Vor Ort",
  unknown: "Keine Angabe",
};

/** schema.org employment types as the header's "Umfang" pills. */
export const EMPLOYMENT_LABELS: Record<string, string> = {
  FULL_TIME: "Vollzeit",
  PART_TIME: "Teilzeit",
  CONTRACTOR: "Freiberuflich",
  TEMPORARY: "Befristet",
  INTERN: "Praktikum",
  VOLUNTEER: "Ehrenamt",
  PER_DIEM: "Tagweise",
  OTHER: "Sonstige Anstellung",
};

export const COMMUTE_MODE_LABELS: Record<string, string> = {
  transit: "ÖPNV",
  bike: "Fahrrad",
  car: "Auto",
  walk: "Zu Fuß",
};

export const SALUTATION_LABELS: Record<string, string> = { "": "Keine", Frau: "Frau", Herr: "Herr" };

export const OFFLINE_HINT =
  "Die ursprüngliche Stellenanzeige ist nicht mehr verfügbar. Deine gespeicherten Inhalte bleiben erhalten.";
