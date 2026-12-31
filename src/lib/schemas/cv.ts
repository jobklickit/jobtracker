// The CV upload's rules, shared by the server, which checks
// them, and the upload fields of the profile page and onboarding, which show them.

/** Stored and downloadable; only pdf, docx and odt can be read (extract.ts). */
export const CV_TYPES = ["pdf", "doc", "docx", "odt"] as const;
export const CV_ACCEPT = CV_TYPES.map((type) => `.${type}`).join(",");
export const CV_MAX_MB = 10;
export const CV_HELP = `PDF, Word oder ODT, höchstens ${CV_MAX_MB} MB.`;

/** The upload's messages. */
export const CV_MESSAGES = {
  required: "Dieses Feld ist zwingend erforderlich.",
  empty: "Die übertragene Datei ist leer.",
  tooLarge: `Die Datei ist größer als ${CV_MAX_MB} MB.`,
  extension: (extension: string) =>
    `Dateiendung „${extension}“ ist nicht erlaubt. Erlaubte Dateiendungen sind: „${CV_TYPES.join(", ")}“.`,
} as const;

/** The upload's problem, or null when the file may be stored. */
export function cvFileProblem(file: { name: string; size: number } | null | undefined): string | null {
  if (!file || !file.name) return CV_MESSAGES.required;
  if (file.size === 0) return CV_MESSAGES.empty;
  const dot = file.name.lastIndexOf(".");
  const extension = dot >= 0 ? file.name.slice(dot + 1) : "";
  if (!(CV_TYPES as readonly string[]).includes(extension.toLowerCase())) return CV_MESSAGES.extension(extension);
  if (file.size > CV_MAX_MB * 1024 * 1024) return CV_MESSAGES.tooLarge;
  return null;
}
