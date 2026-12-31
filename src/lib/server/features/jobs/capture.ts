// Stelle hinzufügen: the new-job form's save,
// with its optional first note, and the address-bar shortcut <app>/https://example.com/job.
import { count, eq } from "drizzle-orm";
import { intakeForm, type IntakeForm } from "../../../schemas/intake.ts";
import type { Ctx } from "../../context.ts";
import { notes } from "../../db/schema/index.ts";
import { parse } from "../../errors.ts";
import { checkCount, limit } from "../../limits.ts";
import { saveJob, type SaveMode, type Saved } from "./intake.ts";
import type { Source, Tx } from "./snapshots.ts";

/** Whether a JSON value counts as given (Python truthiness, as the old form tested it): `{}` and `[]` do not. */
function given(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === "object") return Object.keys(value).length > 0;
  return Boolean(value);
}

/**
 * How the form's fields are saved: pasted text or a loaded listing is a capture (source `fetch` when it carries the
 * publisher's JSON-LD), a link alone is fetched in the background, anything else is typed in by hand.
 */
export function ingestMode(fields: Pick<IntakeForm, "url" | "text" | "structured_data" | "via">): {
  mode: SaveMode;
  source: Source;
} {
  if (fields.text.trim() || given(fields.structured_data))
    return { mode: "capture", source: given(fields.structured_data) ? "fetch" : "paste" };
  if (fields.url) return { mode: "link", source: fields.via === "shortcut" ? "shortcut" : "link" };
  return { mode: "manual", source: "manual" };
}

/** The first note on a job, in the save's transaction. */
async function addFirstNote(tx: Tx, ctx: Ctx, jobId: number, text: string): Promise<void> {
  const [row] = await tx.select({ n: count() }).from(notes).where(eq(notes.jobId, jobId));
  checkCount(row?.n ?? 0, "NOTES_PER_JOB", "Notizen pro Stelle");
  await tx.insert(notes).values({ ownerId: ctx.user.id, jobId, text });
}

/**
 * Saves the new-job form (`intakeForm`). The optional note is saved with the job or not at all; on a job saved
 * before it is added there. `created: false` means the link was saved already.
 */
export async function captureJob(ctx: Ctx, input: unknown): Promise<Saved> {
  const fields = parse(intakeForm(limit("NOTE")), input);
  const { mode, source } = ingestMode(fields);
  const note = fields.note;
  return saveJob(
    ctx,
    {
      mode,
      source,
      url: fields.url,
      text: fields.text,
      structuredData: given(fields.structured_data) ? fields.structured_data : undefined,
      title: fields.title,
      company: fields.company,
      location: fields.location,
      status: fields.status,
    },
    note ? { within: (tx, saved) => addFirstNote(tx, ctx, saved.id, note) } : {},
  );
}

const SHORTCUT = /^\/(https?):\/+(.*)$/;

/**
 * <app>/https://example.com/job → the new-job page with that link. Repairs a double slash
 * that a proxy collapsed and keeps the query string. GET and HEAD only, so a link preview never saves anything;
 * other methods get 405. Null for every other path.
 */
export function shortcutRedirect(method: string, url: URL): Response | null {
  const match = SHORTCUT.exec(url.pathname);
  if (!match) return null;
  if (method !== "GET" && method !== "HEAD")
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  const target = `${match[1]}://${match[2]}${url.search}`;
  const query = new URLSearchParams({ url: target, via: "shortcut" });
  return new Response(null, { status: 302, headers: { Location: `/jobs/new?${query}` } });
}
