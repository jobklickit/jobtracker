// Operations an AI assistant calls over MCP,
// with the old tools' arguments (strings) and result shapes. Kept here, next to the REST API, so the MCP endpoint only
// parses JSON-RPC and wraps these: a failure the model should read is a ToolError (German message, a tool result with
// `isError`), never a protocol error.
//
//   searchJobs(ctx, {query, status, since})     → {results, total}
//   fetchJob(ctx, id)                           → {id, title, text, url, metadata}
//   saveJobForAssistant(ctx, {url, text, title, company, location}, {load}) → {id, created, url, message, similar}
//   setJobStatus(ctx, id, status)               → {id, status, label}
//   addJobNote(ctx, id, text)                   → {id, message}
//
// Elsewhere: the token lookup is `tokenOwner` (features/accounts/tokens.ts), the profile for `get_profile` reads
// `profileRow` and `profileEntries` (features/profile/queries.ts), the MCP protocol versions the server card announces
// are `MCP_PROTOCOL_VERSIONS` (./discovery.ts).
import { and, desc, eq, gte, ilike, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import {
  analysisResults,
  jobAnalysis,
  jobImports,
  jobs,
  jobSnapshots,
  JOB_STATUSES,
  notes,
  suggestions,
  type JobStatus,
} from "../../db/schema/index.ts";
import { NotFoundError, ValidationError } from "../../errors.ts";
import { DRF } from "../../http/drf.ts";
import { limit, tooLong } from "../../limits.ts";
import { MESSAGES } from "../../../schemas/fields.ts";
import { plainText } from "../analysis/highlight.ts";
import { casefold } from "../finder/match.ts";
import { changeStatus } from "../jobs/header.ts";
import { saveJob, type Saved } from "../jobs/intake.ts";
import type { Tx } from "../jobs/snapshots.ts";
import { berlinToday, STATUS_LABELS } from "../jobs/rules.ts";
import { addNote } from "../notes/commands.ts";
import { jobPageUrl } from "./jobs.ts";

/** A failed tool call, shown to the model as it is. */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolError";
  }
}

/** "NEW (Hinzugefügt), APPLIED (Beworben), …" */
export const STATUS_CHOICES = JOB_STATUSES.map((status) => `${status} (${STATUS_LABELS[status]})`).join(", ");

const unknownJob = (id: unknown) => new ToolError(`Keine Bewerbung mit der ID ${id ?? "None"}.`);

/** Python's int(): an id given as text or number. */
function jobId(id: unknown): number {
  const text = String(id ?? "").trim();
  if (!/^[+-]?\d+$/.test(text) || !Number.isSafeInteger(Number(text))) throw unknownJob(id);
  return Number(text);
}

async function ownJob(ctx: Ctx, id: unknown) {
  const [job] = await ctx.db
    .select()
    .from(jobs)
    .where(and(eq(jobs.id, jobId(id)), eq(jobs.ownerId, ctx.user.id)));
  if (!job) throw unknownJob(id);
  return job;
}

/** The UTC calendar day, as the old code printed stored timestamps. */
export const utcDay = (at: Date) => at.toISOString().slice(0, 10);

/** A day argument ("since"); anything else is the ToolError "<name> muss ein Datum sein (JJJJ-MM-TT)." */
export function isoDate(value: string, name: string): string {
  const text = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const day = match ? new Date(`${text}T00:00:00Z`) : null;
  if (!day || Number.isNaN(day.getTime()) || utcDay(day) !== text)
    throw new ToolError(`${name} muss ein Datum sein (JJJJ-MM-TT).`);
  return text;
}

const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

/** `search`: the user's saved jobs, newest change first; every word of `query` in title, company, location or tags. */
export async function searchJobs(ctx: Ctx, input: { query?: string; status?: string; since?: string }) {
  const where: SQL[] = [eq(jobs.ownerId, ctx.user.id)];
  if (input.status) where.push(eq(jobs.status, input.status as JobStatus));
  if (input.since) {
    const since = isoDate(input.since, "since");
    where.push(gte(sql`(${jobs.updatedAt} at time zone 'Europe/Berlin')::date`, sql`${since}::date`));
  }
  for (const word of (input.query ?? "").split(/\s+/).filter(Boolean)) {
    const pattern = `%${escapeLike(word)}%`;
    where.push(
      or(
        ilike(jobs.title, pattern),
        ilike(jobs.company, pattern),
        ilike(jobs.location, pattern),
        ilike(sql`${jobs.tags}::text`, pattern),
      )!,
    );
  }
  const rows = await ctx.db
    .select()
    .from(jobs)
    .where(and(...where))
    .orderBy(desc(jobs.updatedAt), desc(jobs.id));
  return {
    // The first three fields are ChatGPT's connector shape; the rest spare the model parsing the title.
    results: rows.slice(0, 50).map((j) => ({
      id: String(j.id),
      url: jobPageUrl(j.id),
      title: `${j.title || "Stelle ohne Titel"} – ${j.company || "Firma unbekannt"} (${STATUS_LABELS[j.status]})`,
      status: j.status,
      company: j.company,
      location: j.location,
      saved: utcDay(j.createdAt),
      updated: utcDay(j.updatedAt),
      listing_unavailable: j.listingUnavailableAt !== null,
    })),
    // More than the 50 shown: narrow with query, status or since.
    total: rows.length,
  };
}

/** `fetch`: one job as labelled lines for the model, with its ad and up to 20 notes. */
export async function fetchJob(ctx: Ctx, id: unknown) {
  const job = await ownJob(ctx, id);
  const [[analysis], [digest], [snapshot], noteRows] = await Promise.all([
    ctx.db.select().from(jobAnalysis).where(eq(jobAnalysis.jobId, job.id)),
    ctx.db
      .select({ data: analysisResults.data })
      .from(analysisResults)
      .where(
        and(eq(analysisResults.jobId, job.id), eq(analysisResults.kind, "digest"), eq(analysisResults.status, "ready")),
      ),
    ctx.db
      .select({ text: jobSnapshots.rawText })
      .from(jobSnapshots)
      .where(eq(jobSnapshots.jobId, job.id))
      .orderBy(desc(jobSnapshots.capturedAt), desc(jobSnapshots.id))
      .limit(1),
    ctx.db
      .select({ text: notes.text, createdAt: notes.createdAt })
      .from(notes)
      .where(eq(notes.jobId, job.id))
      .orderBy(desc(notes.createdAt), desc(notes.id))
      .limit(20),
  ]);
  const parsed = analysis?.inputFingerprint ? analysis : undefined;
  const lines = [
    `Stelle: ${job.title}`,
    `Firma: ${job.company}`,
    `Ort: ${job.location}`,
    `Status: ${STATUS_LABELS[job.status]}`,
    `Gespeichert: ${utcDay(job.createdAt)}`,
  ];
  if (job.url) lines.push(`Anzeige: ${job.url}`);
  if (job.listingUnavailableAt)
    lines.push(`Anzeige nicht mehr online (geprüft am ${utcDay(job.listingUnavailableAt)}).`);
  // Until when the ad is valid by its own markup (schema.org validThrough); often, not always, the deadline.
  let validThrough: string | null = null;
  try {
    validThrough = isoDate((parsed?.validThrough ?? "").slice(0, 10), "valid_through");
  } catch {
    validThrough = null;
  }
  if (validThrough)
    lines.push(`Anzeige gültig bis: ${validThrough}${validThrough < berlinToday() ? " (abgelaufen)" : ""}`);
  if (parsed) {
    if (parsed.employmentType) lines.push(`Anstellung: ${parsed.employmentType}`);
    if (parsed.remoteType) lines.push(`Arbeitsort: ${parsed.remoteType}`);
    const amount = (value: string | null) => (value && Number(value) ? value : "?");
    if (Number(parsed.salaryMin) || Number(parsed.salaryMax))
      lines.push(`Gehalt: ${amount(parsed.salaryMin)}–${amount(parsed.salaryMax)} ${parsed.salaryCurrency}`);
    const role = (digest?.data as { role?: string } | null | undefined)?.role;
    if (role) lines.push(`\nKurzfassung: ${role}`);
    if (parsed.description) lines.push(`\nAnzeigentext:\n${plainText(parsed.description)}`);
  } else if (snapshot?.text) lines.push(`\nAnzeigentext:\n${snapshot.text}`);
  if (noteRows.length)
    lines.push("\nNotizen:\n" + noteRows.map((n) => `- ${utcDay(n.createdAt)}: ${n.text}`).join("\n"));
  return {
    id: String(job.id),
    title: `${job.title} – ${job.company}`,
    text: lines.join("\n"),
    url: jobPageUrl(job.id),
    metadata: {
      status: job.status,
      company: job.company,
      location: job.location,
      valid_through: validThrough,
      listing_unavailable: job.listingUnavailableAt !== null,
    },
  };
}

// Words every other employer shares: no sign of the same employer.
const COMMON_COMPANY_WORDS = new Set([
  "gmbh",
  "group",
  "gruppe",
  "germany",
  "deutschland",
  "holding",
  "international",
  "universität",
  "university",
  "hochschule",
  "institut",
  "klinikum",
]);
const companyWords = (company: string) =>
  new Set(
    [...casefold(company).matchAll(/[\p{L}\p{N}_]{4,}/gu)].map((m) => m[0]).filter((w) => !COMMON_COMPANY_WORDS.has(w)),
  );

/**
 * Saved jobs that look like the same position under another link: one title contains the other and the employers
 * share a word ("Bosch" / "Robert Bosch GmbH"). A hint only; never merged.
 */
async function similarJobs(ctx: Ctx, job: { id: number; title: string; company: string }) {
  const title = casefold(job.title).trim();
  const words = companyWords(job.company);
  if (!title || !words.size) return [];
  const others = await ctx.db
    .select({ id: jobs.id, title: jobs.title, company: jobs.company, status: jobs.status })
    .from(jobs)
    .where(and(eq(jobs.ownerId, ctx.user.id), ne(jobs.id, job.id), ne(jobs.title, "")))
    .orderBy(desc(jobs.createdAt), desc(jobs.id));
  return others
    .filter((other) => {
      const otherTitle = casefold(other.title);
      const shared = [...companyWords(other.company)].some((word) => words.has(word));
      return (otherTitle.includes(title) || title.includes(otherTitle.trim())) && shared;
    })
    .slice(0, 5)
    .map((other) => ({
      id: String(other.id),
      title: other.title,
      company: other.company,
      status: other.status,
      url: jobPageUrl(other.id),
    }));
}

/** Why a link a new job got from an AI assistant was not fetched: shown on the job page next to "Erneut versuchen". */
export const NOT_LOADED =
  "Nicht automatisch geladen, weil ein KI-Assistent diesen Link gespeichert hat. Prüfe den Link und lade die " +
  "Anzeige mit „Erneut versuchen“.";

/**
 * `save_job`: text → a capture, else a URL → a link (loaded in the background), else title and company → by hand.
 * Saved, an open suggestion with that URL is gone from "Jobs auswählen". A new job lists similar saved ones.
 * `load: false` saves a new link without fetching it: its import starts failed with NOT_LOADED, so the user loads it
 * from the job page (MCP passes it for links the user never got from the app, which a prompt injection could plant).
 */
export async function saveJobForAssistant(
  ctx: Ctx,
  input: { url?: string; text?: string; title?: string; company?: string; location?: string },
  { load = true }: { load?: boolean } = {},
) {
  const { url = "", text = "", title = "", company = "", location = "" } = input;
  const mode = text ? "capture" : url ? "link" : title && company ? "manual" : null;
  if (!mode) throw new ToolError("Gib einen Link, den Anzeigentext oder Stelle und Firma an.");
  let saved: { id: number; created: boolean };
  let held = false;
  // The fetch task skips an import that is no longer pending.
  const hold = async (tx: Tx, job: Saved) => {
    if (!job.created) return;
    const failed = await tx
      .update(jobImports)
      .set({ state: "failed", error: NOT_LOADED })
      .where(and(eq(jobImports.jobId, job.id), eq(jobImports.state, "pending")))
      .returning({ id: jobImports.id });
    held = failed.length > 0;
  };
  try {
    saved = await saveJob(
      ctx,
      { mode, source: "mcp", url, text, title, company, location },
      !load && mode === "link" ? { within: hold } : {},
    );
  } catch (error) {
    // MCP clients get this message for a bad link, not the form's.
    if (error instanceof ValidationError)
      throw new ToolError(
        Object.values(error.fields)
          .flat()
          .map((message) => (message === MESSAGES.url ? DRF.url : message))
          .join(" "),
      );
    throw error;
  }
  if (url)
    await ctx.db
      .delete(suggestions)
      .where(and(eq(suggestions.ownerId, ctx.user.id), eq(suggestions.url, url), isNull(suggestions.dismissedAt)));
  const job = await ownJob(ctx, saved.id);
  const similar = saved.created ? await similarJobs(ctx, job) : [];
  let message = saved.created ? "Gespeichert." : "Diese Stelle war schon gespeichert.";
  if (held)
    message +=
      " Die Anzeige wurde nicht automatisch geladen, weil der Link nicht aus find_jobs oder den Vorschlägen der " +
      "Suchagenten stammt. Die Person kann sie in jobklick.it mit „Erneut versuchen“ laden oder den Anzeigentext " +
      "einfügen.";
  if (similar.length)
    message += " Vielleicht dieselbe Stelle wie eine schon gespeicherte (similar); nichts wurde zusammengeführt.";
  return { id: String(saved.id), created: saved.created, url: jobPageUrl(saved.id), message, similar };
}

/** `set_status`: the status with its date rules (header's changeStatus). */
export async function setJobStatus(ctx: Ctx, id: unknown, status: string) {
  if (!(JOB_STATUSES as readonly string[]).includes(status))
    throw new ToolError(`Unbekannter Status. Erlaubt: ${STATUS_CHOICES}`);
  const job = await ownJob(ctx, id);
  try {
    await changeStatus(ctx, job.id, { status });
  } catch (error) {
    if (error instanceof NotFoundError) throw unknownJob(id);
    throw error;
  }
  return { id: String(job.id), status, label: STATUS_LABELS[status as JobStatus] };
}

/** `add_note`: a note by the AI on the job (the note limits apply); the job counts as changed. */
export async function addJobNote(ctx: Ctx, id: unknown, text: string) {
  if (!text.trim()) throw new ToolError("Die Notiz ist leer.");
  const job = await ownJob(ctx, id);
  // MCP clients get this limit message, not the form's.
  if (Array.from(text.trim()).length > limit("NOTE")) throw new ToolError(tooLong("Die Notiz", limit("NOTE")));
  try {
    await addNote(ctx, { job: job.id, text: text.trim() }, { source: "ai" });
  } catch (error) {
    if (error instanceof ValidationError) throw new ToolError(Object.values(error.fields).flat().join(" "));
    if (error instanceof NotFoundError) throw unknownJob(id);
    throw error;
  }
  await ctx.db.update(jobs).set({ updatedAt: new Date() }).where(eq(jobs.id, job.id));
  return { id: String(job.id), message: "Notiz gespeichert." };
}
