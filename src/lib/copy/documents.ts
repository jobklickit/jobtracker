// German labels of the documents' values.
// The server sends values; these name them. The CV headings are also printed
// in the PDF, so the server reads them from here too.

export const KIND_LABELS: Record<string, string> = {
  letter: "Motivationsschreiben",
  formal: "Formeller Brief",
  text: "Freier Text",
};

/** "+ Dokument": the hint under each kind (and its tooltip). */
export const KIND_HINTS: Record<string, string> = {
  letter: "Mit Vorlage und KI-Entwurf, als PDF",
  formal: "Mit Briefkopf und Betreff, als PDF",
  text: "Zum Beispiel eine E-Mail",
};

/** "Oder mit Vorlage": the hint under each mail draft. */
export const STARTER_HINTS: Record<string, string> = {
  followup: "Wenn keine Rückmeldung kommt",
  question: "Eine Frage vor oder nach der Bewerbung",
};

export const STYLE_CHOICES = [
  { value: "sachlich", label: "Sachlich" },
  { value: "persoenlich", label: "Persönlich" },
  { value: "selbstbewusst", label: "Selbstbewusst" },
  { value: "knapp", label: "Knapp" },
  { value: "locker", label: "Locker" },
] as const;

export const FONT_CHOICES = [
  { value: "Libertinus Serif", label: "Serif" },
  { value: "Liberation Sans", label: "Serifenlos (wie Arial)" },
  { value: "New Computer Modern", label: "Klassisch" },
] as const;

/** The letter's language: "" follows the ad. */
export const LANGUAGE_CHOICES = [
  { value: "", label: "Automatisch" },
  { value: "de", label: "Deutsch" },
  { value: "en", label: "Englisch" },
  { value: "fr", label: "Französisch" },
  { value: "es", label: "Spanisch" },
  { value: "it", label: "Italienisch" },
  { value: "nl", label: "Niederländisch" },
  { value: "pt", label: "Portugiesisch" },
  { value: "pl", label: "Polnisch" },
  { value: "cs", label: "Tschechisch" },
  { value: "sv", label: "Schwedisch" },
  { value: "da", label: "Dänisch" },
  { value: "no", label: "Norwegisch" },
  { value: "fi", label: "Finnisch" },
] as const;

/** The "Aufbau" checklist: name and what the part is for. */
export const PARTS = [
  { key: "anrede", label: "Anrede & Einstieg", hint: "Warum diese Stelle, warum jetzt" },
  { key: "motivation", label: "Motivation", hint: "Was dich an der Rolle reizt" },
  { key: "qualifikation", label: "Qualifikation", hint: "Belege aus deinem Werdegang" },
  { key: "passung", label: "Mehrwert & Passung", hint: "Was du in den ersten Monaten bewegst" },
  { key: "schluss", label: "Schluss", hint: "Starttermin und Gesprächswunsch" },
] as const;

/** The paragraph bar's buttons. */
export const PARAGRAPH_MODES = [
  { mode: "shorter", label: "Kürzer" },
  { mode: "concrete", label: "Konkreter" },
  { mode: "tone", label: "Anderer Ton" },
] as const;

export const CV_LAYOUT_CHOICES = [
  { value: "klassisch", label: "Klassisch" },
  { value: "modern", label: "Modern" },
  { value: "kompakt", label: "Kompakt" },
] as const;

/** The CV's section headings, on the page and in the PDF. */
export const CV_HEADINGS: Record<"de" | "en", Record<string, string>> = {
  de: {
    summary: "Kurzprofil",
    experience: "Erfahrung",
    education: "Ausbildung",
    skills: "Skills",
    languages: "Sprachen",
    since: "seit",
  },
  en: {
    summary: "Profile",
    experience: "Experience",
    education: "Education",
    skills: "Skills",
    languages: "Languages",
    since: "since",
  },
};

/** Download file stems by kind: "Anschreiben Acme.pdf". */
export const FILE_STEMS: Record<string, string> = { letter: "Anschreiben", formal: "Brief", text: "Dokument" };
