// "Mehrere aus Datei": many jobs from one
// uploaded file: a link list, a spreadsheet (CSV), a JSON export, notes, or saved ads as PDF/Word. A plain list of
// links needs no AI; anything else is read by the AI, which may only point at what is in the file (links, names, ad
// text). Every job is saved through saveJob; fetching and analysis are queued as for any other save.
//
// The AI reads the file inside the request, as before (one call, the page says it may take a minute): the user waits
// for the counts, and the errors belong on the upload field.
import { describeAiError } from "../../ai/errors.ts";
import { jobFileProblem } from "../../../schemas/intake.ts";
import { NoAiError } from "../../ai/client.ts";
import { extractJobs, type ListedJob } from "../../ai/tasks/extract-jobs.ts";
import type { Ctx } from "../../context.ts";
import { notes, type JobStatus } from "../../db/schema/index.ts";
import { ValidationError } from "../../errors.ts";
import { casefold } from "../analysis/rules.ts";
import { extractText, UnreadableDocument } from "../documents/extract.ts";
import { MAX_TEXT, TOO_LARGE } from "../documents/limits.ts";
import { kindFor } from "../notes/commands.ts";
import { saveJob, type SaveJob } from "./intake.ts";

/** At most this many jobs per file; the AI is told so too. */
export const MAX_FILE_JOBS = 50;
export const WRONG_KIND =
  "Diese Dateiart kann ich nicht lesen. Möglich sind TXT, CSV, JSON, Markdown, PDF, DOCX und ODT.";
export const EMPTY = "Die Datei ist leer.";
export const AI_FAILED = (reason: string) => `Die KI konnte die Datei nicht auswerten: ${reason}`;

const TEXT_TYPES = new Set(["txt", "csv", "json", "md"]);
const DOCUMENT_TYPES = new Set(["pdf", "docx", "odt"]);
const URL = /https?:\/\/[^\s"'<>]+/g;
const WHOLE_URL = /^https?:\/\/[^\s"'<>]+$/;
/** Python's `str.strip("\"'()[]{}<>,;")`. */
const WRAPPING = /^["'()[\]{}<>,;]+|["'()[\]{}<>,;]+$/g;

export interface ImportCounts {
  created: number;
  existing: number;
  skipped: number;
  /** The AI read the file (it was not a plain link list). */
  ai: boolean;
}

/** Python's `data.decode("cp1252", errors="replace")`: the five bytes cp1252 leaves undefined become U+FFFD. */
function cp1252(data: Uint8Array): string {
  return new TextDecoder("windows-1252").decode(data).replace(/[\u0081\u008d\u008f\u0090\u009d]/g, "�");
}

/**
 * The file's text: PDF, DOCX and ODT through the document reader (a child process), text files as UTF-8 (a BOM
 * dropped) or else Windows-1252 (CSV saved by Excel on Windows). Throws UnreadableDocument with the user's message.
 */
export async function fileText(name: string, data: Uint8Array): Promise<string> {
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  if (DOCUMENT_TYPES.has(extension)) return extractText(data, name);
  if (!TEXT_TYPES.has(extension)) throw new UnreadableDocument(WRONG_KIND);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    text = cp1252(data);
  }
  if (text.length > MAX_TEXT) throw new UnreadableDocument(TOO_LARGE);
  return text.trim();
}

/** A plain list of links (separated by whitespace, commas or semicolons): one item per distinct link; else null. */
export function linkList(text: string): { url: string }[] | null {
  const tokens = text
    .split(/[\s,;]+/)
    .map((token) => token.replace(WRAPPING, ""))
    .filter(Boolean);
  if (!tokens.every((token) => WHOLE_URL.test(token))) return null;
  return [...new Set(tokens)].map((url) => ({ url }));
}

const squash = (value: string) => casefold(value.split(/\s+/).filter(Boolean).join(" "));

type Item = Partial<Record<keyof ListedJob, string | null>>;

/**
 * saveJob's input for one item. The AI only points at what is in the file: a link must occur in it as written,
 * title, company and location in its prose (not just inside a link), the ad text in the file; anything else is
 * dropped. Statuses of older exports (INTERESTING, APPLY, ARCHIVED) become NEW.
 */
export function groundedItem(item: Item, text: string): Omit<SaveJob, "source"> {
  const inFile = squash(text);
  const prose = squash(text.replace(URL, " "));
  const get = (key: keyof ListedJob) => (item[key] ?? "").trim();
  const written = (key: keyof ListedJob) => (prose.includes(squash(get(key))) ? get(key) : "");
  const url = text.includes(get("url")) ? get("url") : "";
  const ad = inFile.includes(squash(get("text"))) ? get("text") : "";
  const status = get("status");
  return {
    url,
    text: ad,
    mode: ad ? "capture" : url ? "link" : "manual",
    title: written("title").slice(0, 500),
    company: written("company").slice(0, 300),
    location: written("location").slice(0, 300),
    status: (["INTERESTING", "APPLY", "ARCHIVED"].includes(status) ? "NEW" : status || "NEW") as JobStatus,
  };
}

/** The items in the file and whether the AI read them (a link list needs none). */
async function jobsInFile(ctx: Ctx, name: string, text: string): Promise<{ items: Item[]; ai: boolean }> {
  const links = linkList(text);
  if (links) return { items: links, ai: false };
  return { items: await extractJobs(ctx, text, name, MAX_FILE_JOBS), ai: true };
}

/**
 * Adds every job found in the file (at most 50): new ones are created, known links found; an item that cannot be
 * saved (neither link nor title and company, the job limit) is skipped. An item's notes become a note on a new job.
 * Throws ValidationError on `file`: the upload's problem, an unreadable or empty file, no AI, or the AI's failure.
 */
export async function importJobsFile(ctx: Ctx, file: File | null | undefined): Promise<ImportCounts> {
  const problem = jobFileProblem(file);
  if (problem || !file) throw ValidationError.of("file", problem ?? "");
  let items: Item[];
  let ai: boolean;
  let text: string;
  try {
    text = await fileText(file.name, new Uint8Array(await file.arrayBuffer()));
    if (!text) throw new UnreadableDocument(EMPTY);
    ({ items, ai } = await jobsInFile(ctx, file.name, text));
  } catch (error) {
    if (error instanceof UnreadableDocument || error instanceof NoAiError)
      throw ValidationError.of("file", error.message);
    // Provider errors vary: the same recoverable failure for all of them.
    console.warn("Reading a job file with AI failed", describeAiError(error));
    throw ValidationError.of("file", AI_FAILED(describeAiError(error)));
  }

  const counts: ImportCounts = { created: 0, existing: 0, skipped: 0, ai };
  for (const item of items.slice(0, MAX_FILE_JOBS)) {
    const note = (item.notes ?? "").trim();
    try {
      const saved = await saveJob(
        ctx,
        { ...groundedItem(item, text), source: "file" },
        {
          async within(tx, { id, created }) {
            if (created && note)
              await tx.insert(notes).values({ ownerId: ctx.user.id, jobId: id, kind: kindFor(note), text: note });
          },
        },
      );
      counts[saved.created ? "created" : "existing"] += 1;
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
      counts.skipped += 1; // e.g. neither link nor title and company
    }
  }
  return counts;
}

/** The flash after an import that found something; null when nothing was found. */
export function importNotice(counts: ImportCounts): string | null {
  if (!counts.created && !counts.existing) return null;
  const parts = [`${counts.created} neu`];
  if (counts.existing) parts.push(`${counts.existing} schon gespeichert`);
  if (counts.skipped) parts.push(`${counts.skipped} ohne Link oder Firma übersprungen`);
  return `Import: ${parts.join(", ")}. Die Anzeigen werden im Hintergrund geladen.`;
}
