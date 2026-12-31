// The downloads: a letter as PDF or Word, the tailored CV as PDF,
// or the profile's own uploaded CV when the Lebenslauf tab says so. Rendering is quick and local (typst), so it runs
// in the request.
import { readFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative } from "node:path";
import { and, eq } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { contacts, coverLetters, tailoredCvs } from "../../db/schema/index.ts";
import { env } from "../../env.ts";
import { NotFoundError, ValidationError } from "../../errors.ts";
import { FILE_STEMS } from "../../../copy/documents.ts";
import { berlinToday } from "../jobs/rules.ts";
import { cvPayload, profileCv, rendered, type CvLanguage } from "./cv.ts";
import { letterDocx } from "./docx.ts";
import { cvProfile, ownedJob, writer } from "./queries.ts";
import { contactLabel, letterData, mailSubject } from "./rules.ts";
import { RenderError, renderPdf } from "./typst.ts";

export const PDF_FAILED = "Das PDF konnte nicht erstellt werden.";
export const PDF_ONLY_LETTERS = "PDF ist nur für formelle Briefe verfügbar.";

export interface FileDownload {
  bytes: Uint8Array;
  name: string;
  type: string;
  /** Opened in the browser (PDF) or saved (Word, the uploaded CV). */
  inline: boolean;
}

const fail = (message: string) => ValidationError.of("__all__", message);

/** The document and what its letterhead needs. */
async function letterOf(ctx: Ctx, jobId: number, documentId: number) {
  const job = await ownedJob(ctx.db, ctx, jobId);
  const [document] = await ctx.db
    .select()
    .from(coverLetters)
    .where(and(eq(coverLetters.id, documentId), eq(coverLetters.jobId, jobId)));
  if (!document) throw new NotFoundError();
  const [person] = document.contactId
    ? await ctx.db.select().from(contacts).where(eq(contacts.id, document.contactId))
    : [];
  const who = await writer(ctx.db, ctx);
  const data = letterData(
    document.text,
    job,
    { ...who, letterFont: who.letterFont },
    person ? contactLabel(person) : "",
    mailSubject(document, job.title),
    berlinToday(),
  );
  return { job, document, data };
}

/** "PDF herunterladen": letters and formal letters only. */
export async function documentPdf(ctx: Ctx, jobId: number, documentId: number): Promise<FileDownload> {
  const { job, document, data } = await letterOf(ctx, jobId, documentId);
  if (document.kind === "text") throw fail(PDF_ONLY_LETTERS);
  try {
    const { pdf } = await renderPdf("letter", data);
    const stem = document.kind === "letter" ? "Anschreiben" : "Brief";
    return { bytes: pdf, name: `${stem} ${job.company || "Bewerbung"}.pdf`, type: "application/pdf", inline: true };
  } catch (error) {
    if (!(error instanceof RenderError)) throw error;
    console.warn(`letter PDF of document ${documentId} failed`, error.message);
    throw fail(PDF_FAILED);
  }
}

/** "Als Word herunterladen": every kind; a free text gets its subject and body only. */
export async function documentDocx(ctx: Ctx, jobId: number, documentId: number): Promise<FileDownload> {
  const { job, document, data } = await letterOf(ctx, jobId, documentId);
  return {
    bytes: letterDocx(data, document.kind !== "text"),
    name: `${FILE_STEMS[document.kind] ?? "Dokument"} ${job.company || "Bewerbung"}.docx`,
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    inline: false,
  };
}

/** Content types of the CV formats an upload can have. */
const UPLOAD_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  doc: "application/msword",
  odt: "application/vnd.oasis.opendocument.text",
  txt: "text/plain",
};

/** The uploaded CV inside the uploads folder, or null when it is missing. */
async function uploadedCv(cvPath: string): Promise<{ bytes: Uint8Array; name: string } | null> {
  const root = env.uploadsDir;
  const file = join(root, cvPath);
  const inside = relative(root, file);
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) return null;
  try {
    return { bytes: new Uint8Array(await readFile(file)), name: basename(file) };
  } catch {
    return null;
  }
}

/** The Lebenslauf for this job: the uploaded file when chosen and present, else the generated PDF. */
export async function cvPdf(ctx: Ctx, jobId: number): Promise<FileDownload> {
  const job = await ownedJob(ctx.db, ctx, jobId);
  const [stored] = await ctx.db.select().from(tailoredCvs).where(eq(tailoredCvs.jobId, jobId));
  const who = await writer(ctx.db, ctx);
  if (stored?.useUpload && who.cvPath) {
    const file = await uploadedCv(who.cvPath);
    if (file)
      return {
        ...file,
        type: UPLOAD_TYPES[file.name.split(".").at(-1)?.toLowerCase() ?? ""] ?? "application/octet-stream",
        inline: false,
      };
  }
  // Without a stored CV: German and the default layout (as before; the tab shows the guessed language).
  const language = (stored?.language as CvLanguage | undefined) ?? "de";
  const content = rendered(profileCv(await cvProfile(ctx.db, who), language), stored ?? null);
  try {
    const { pdf } = await renderPdf(
      "cv",
      cvPayload(content, { layout: stored?.layout ?? "klassisch", length: stored?.length ?? 1, language }),
    );
    return { bytes: pdf, name: `Lebenslauf ${job.company || "Bewerbung"}.pdf`, type: "application/pdf", inline: true };
  } catch (error) {
    if (!(error instanceof RenderError)) throw error;
    console.warn(`CV PDF of job ${jobId} failed`, error.message);
    throw fail(PDF_FAILED);
  }
}
