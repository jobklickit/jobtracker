// Stelle hinzufügen: what the user has typed or loaded but not saved yet. One draft for
// all tabs, so switching tabs keeps it; each tab's form posts only its own part of it.
import type { CaptureStep } from "../../schemas/intake.ts";

export type FieldErrors = Record<string, string[]>;

/** What "Übernehmen" read from the listing (the preview action's `preview`). */
export interface Preview {
  title?: string;
  company?: string;
  location?: string;
  remoteType?: string;
  text: string;
  structuredData: unknown;
}

/** The file import's counts (`imported`, when the file named no job). */
export interface ImportCounts {
  created: number;
  existing: number;
  skipped: number;
  ai: boolean;
}

/**
 * The page's `form`: a failed save echoes its values; the preview answers with the listing, or with its errors; a
 * file that named no job answers with its counts.
 */
export type CaptureResult =
  | { errors: FieldErrors; values: Record<string, string>; preview?: null }
  | { url: string; preview: Preview }
  | { imported: ImportCounts }
  | null
  | undefined;

export const FALLBACK = "Das hat nicht geklappt. Bitte versuche es erneut.";
export const NOTHING_FOUND = "In der Datei wurden keine Stellen gefunden.";
export const PREVIEW_FALLBACK = "Bitte versuche es später erneut.";

function parseJson(value: string | undefined): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

export class CaptureDraft {
  url = $state("");
  title = $state("");
  company = $state("");
  location = $state("");
  status = $state("NEW");
  /** Text and JSON-LD read from the listing at `captured.url`: saved with the job while the link is still that one. */
  captured = $state<{ url: string; text: string; structuredData: unknown }>({
    url: "",
    text: "",
    structuredData: null,
  });
  /** The Text tab's pasted listing. */
  pasted = $state("");
  note = $state("");
  /** remote, hybrid or onsite, as the listing said; shown on the card, not saved. */
  workMode = $state("");
  /** The link the result card belongs to. */
  previewedUrl = $state("");
  previewFailure = $state("");
  /** "Mehrere aus Datei" found no job in the file. */
  importNote = $state("");
  errors = $state<FieldErrors>({});
  error = $state("");
  pending = $state(false);
  busy = $state("");

  /** The card shows while the link is still the one it was loaded from. */
  readonly loaded = $derived(Boolean(this.previewedUrl) && this.previewedUrl === this.url);
  /** The loaded listing, while the link is still its own. */
  readonly listing = $derived(
    this.captured.url === this.url
      ? { text: this.captured.text, structuredData: this.captured.structuredData }
      : { text: "", structuredData: null },
  );

  /** Starts from `?url=`, or from what the server answered without JavaScript (`form`). */
  constructor(url: string, step: CaptureStep, form: CaptureResult) {
    this.url = url;
    if (!form) return;
    if ("imported" in form) {
      this.importNote = NOTHING_FOUND;
      return;
    }
    if ("url" in form) {
      this.applyPreview(form.url, form.preview);
      return;
    }
    const values = form.values;
    this.url = values.url ?? url;
    if (form.preview === null) {
      this.previewFailure = form.errors.url?.join(" ") || PREVIEW_FALLBACK;
      return;
    }
    this.errors = form.errors;
    this.title = values.title ?? "";
    this.company = values.company ?? "";
    this.location = values.location ?? "";
    this.status = values.status || "NEW";
    this.note = values.note ?? "";
    if (step === "text") this.pasted = values.text ?? "";
    else this.captured = { url: this.url, text: values.text ?? "", structuredData: parseJson(values.structured_data) };
  }

  /** Before a request: one at a time, the old messages cleared. */
  start(busy: string): boolean {
    if (this.pending) return false;
    this.pending = true;
    this.busy = busy;
    this.errors = {};
    this.error = "";
    return true;
  }

  clearErrors() {
    this.errors = {};
    this.error = "";
  }

  /** Before "Übernehmen" asks again: the previous listing no longer counts. */
  forgetPreview() {
    this.previewFailure = "";
    this.previewedUrl = "";
    this.captured = { url: "", text: "", structuredData: null };
    this.workMode = "";
  }

  applyPreview(url: string, preview: Preview) {
    this.url = url;
    this.title = preview.title ?? "";
    this.company = preview.company ?? "";
    this.location = preview.location ?? "";
    this.captured = { url, text: preview.text ?? "", structuredData: preview.structuredData ?? null };
    this.workMode = preview.remoteType ?? "";
    this.previewFailure = "";
    this.previewedUrl = url;
  }
}

/** The hidden `structured_data` field: the JSON, or empty. */
export function jsonField(value: unknown): string {
  return value === null || value === undefined ? "" : JSON.stringify(value);
}
