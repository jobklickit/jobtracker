// The bounds and messages of document text extraction, shared by extract.ts and the child
// process it starts. No imports: the child must not load anything of the app.

export const MAX_UPLOAD = 10 * 1024 * 1024;
/** The main XML of a DOCX or ODT, inflated. */
export const MAX_XML = 2 * 1024 * 1024;
/** Characters of extracted text. */
export const MAX_TEXT = 100_000;
export const MAX_PAGES = 20;

export const TOO_LARGE = "Die Datei ist zu umfangreich. Bitte lade eine kürzere Datei hoch.";
export const BROKEN = "Die Datei ließ sich nicht öffnen. Ist sie beschädigt oder passwortgeschützt?";
export const SCANNED =
  "In der Datei ist kaum Text zu finden. Vermutlich ist sie eingescannt; lade eine PDF mit echtem Text hoch.";
export const OLD_FORMAT = "Alte .doc-Dateien kann ich nicht lesen. Speichere die Datei als PDF und lade sie neu hoch.";
export const BUSY = "Gerade wird eine Datei verarbeitet. Bitte versuch es gleich noch einmal.";
export const TOO_SLOW = "Die Verarbeitung dauert zu lange. Bitte lade eine einfachere Datei hoch.";
