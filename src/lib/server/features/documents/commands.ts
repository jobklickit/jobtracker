// The documents' writes. Every
// operation that names a document first saves the submitted editor state, so a failed AI call never loses a draft.
//
// AI runs inside the request: these are clicks the user waits for, as in the old app ("Wird verarbeitet …"); no
// automatic run exists. The model is called outside any transaction. Creates and AI requests carry the client's
// `request_id`: a retry of a finished request answers the stored result (no second charge); see idempotency.ts.
import { describeAiError } from "../../ai/errors.ts";
import { createHash } from "node:crypto";
import { and, asc, count, desc, eq, notInArray } from "drizzle-orm";
import type { z } from "zod";
import type { Ctx } from "../../context.ts";
import {
  contacts,
  coverLetters,
  coverLetterVersions,
  idempotencyKeys,
  letterTemplates,
  profiles,
  tailoredCvs,
  users,
} from "../../db/schema/index.ts";
import { NotFoundError, parse, ValidationError } from "../../errors.ts";
import { fingerprint, idempotent, type Tx } from "../../idempotency.ts";
import { checkCount, limit, tooLong } from "../../limits.ts";
import { notify } from "../../live/notify.ts";
import { NoAiError } from "../../ai/client.ts";
import {
  coverLetter,
  editParagraph,
  followUpMail,
  rewriteLetter,
  type WritingContext,
} from "../../ai/tasks/writing.ts";
import { tailorCv } from "../../ai/tasks/tailor-cv.ts";
import {
  aiInput,
  createInput,
  cvSettingsInput,
  cvToggleInput,
  deleteInput,
  deleteTemplateInput,
  editorFields,
  paragraphInput,
  restoreInput,
  saveInput,
  saveTemplateInput,
  SUBJECT_TOO_LONG,
} from "../../../schemas/documents.ts";
import { berlinToday } from "../jobs/rules.ts";
import { changesFor, clean, material, profileCv, type CvLanguage } from "./cv.ts";
import {
  canonicalOutline,
  contactLabel,
  displayTitle,
  DocumentError,
  fillName,
  FOLLOW_UP_TITLE,
  formatDay,
  hideName,
  isParagraphTask,
  mailDrafts,
  NAME,
  normalizeSubject,
  paragraphSpans,
  paragraphTask,
  PARTS,
  readSelection,
  spliceParagraph,
  wordTarget,
  type LetterPart,
  type ParagraphMode,
} from "./rules.ts";
import {
  cvProfile,
  evidenceItems,
  guessLanguage,
  jobContacts,
  oneDocument,
  ownedJob,
  posting,
  writer,
  type JobDocument,
  type OwnedJob,
  type Writer,
} from "./queries.ts";

export const SAVED = "Gespeichert";
export const AI_WRITTEN = "KI-Text erstellt. Bitte prüfe die Angaben.";
export const KEPT_NEWER = "KI-Text als Version gespeichert; dein neuerer Entwurf bleibt erhalten.";
export const NOT_SAVED = "Nicht gespeichert oder erstellt. Dein Entwurf bleibt erhalten; bitte erneut versuchen.";
export const OTHER_REQUEST = "Diese Anfrage gehört zu einem anderen Entwurf.";
export const DOCUMENT_GONE = "Das Dokument wurde inzwischen gelöscht.";
export const DRAFT_CONFLICT =
  "Dein Entwurf wurde inzwischen geändert. Starte die KI-Anfrage erneut mit dem aktuellen Text.";
export const TAILOR_FAILED = "Die Anpassung hat nicht geklappt. Bitte erneut versuchen.";
export const PROFILE_EMPTY =
  "Dein Bewerberprofil ist noch leer. Trag dort zuerst Erfahrung, Ausbildung oder Skills ein.";
export const TAILORED = "Für diese Stelle angepasst. Bitte prüfe die Änderungen.";

/** What a command answers the editor: the document to open, the notice, and whether it is a replay. */
export interface Outcome {
  selected: number | null;
  notice: string;
  replayed?: boolean;
}

type Editor = z.output<ReturnType<typeof saveInput>>;
type EditorFields = Partial<Omit<Editor, "id">>;
type Row = typeof coverLetters.$inferSelect;

const EDITOR_KEYS = Object.keys(editorFields());

const errorOf = (message: string) => ValidationError.of("__all__", message);

/** The job's document, locked; a missing one, or one of another job, throws NotFoundError. */
async function lockedDocument(tx: Tx, jobId: number, documentId: number): Promise<Row> {
  const [row] = await tx
    .select()
    .from(coverLetters)
    .where(and(eq(coverLetters.id, documentId), eq(coverLetters.jobId, jobId)))
    .for("update");
  if (!row) throw new NotFoundError();
  return row;
}

/** A typed subject over 200 characters is only taken when it is an automatic one. */
function checkTitle(fields: EditorFields, kind: string | undefined, jobTitle: string): void {
  if ((fields.title?.trim().length ?? 0) <= 200) return;
  if (kind !== "letter" || normalizeSubject(fields.title!, jobTitle))
    throw ValidationError.of("title", SUBJECT_TOO_LONG);
}

/** Old save_editor: the submitted fields onto the document (and the writing settings onto the profile). */
async function saveEditor(tx: Tx, ctx: Ctx, job: OwnedJob, document: Row, fields: EditorFields): Promise<Row> {
  const values: Partial<Row> = {};
  if (fields.contact !== undefined) {
    if (fields.contact === null) values.contactId = null;
    else {
      const [person] = await tx
        .select({ id: contacts.id })
        .from(contacts)
        .where(and(eq(contacts.id, fields.contact), eq(contacts.jobId, job.id)));
      if (!person) throw new NotFoundError();
      values.contactId = person.id;
    }
  }
  if (fields.text !== undefined) values.text = fields.text;
  if (fields.title !== undefined) values.title = fields.title.trim();
  if (fields.language !== undefined) values.language = fields.language;
  if (fields.word_target !== undefined) values.wordTarget = fields.word_target;
  if (fields.outline !== undefined) values.outline = canonicalOutline(fields.outline);
  const next = { ...document, ...values };
  if (next.kind === "letter") next.title = normalizeSubject(next.title, job.title);
  else next.title = next.title.slice(0, 200);
  const [saved] = await tx
    .update(coverLetters)
    .set({
      contactId: next.contactId,
      text: next.text,
      title: next.title,
      language: next.language,
      wordTarget: next.wordTarget,
      outline: next.outline,
      updatedAt: new Date(),
    })
    .where(eq(coverLetters.id, document.id))
    .returning();
  const writing: Partial<typeof profiles.$inferInsert> = {};
  if (fields.writing_style !== undefined) writing.writingStyle = fields.writing_style;
  if (fields.writing_notes !== undefined) writing.writingNotes = fields.writing_notes;
  if (fields.letter_font !== undefined) writing.letterFont = fields.letter_font;
  if (Object.keys(writing).length)
    await tx
      .insert(profiles)
      .values({ userId: ctx.user.id, ...writing })
      .onConflictDoUpdate({ target: profiles.userId, set: writing });
  return saved!;
}

/** What makes "the user changed the document meanwhile". */
const editorPrint = (row: Row) => fingerprint([row.text, row.title, row.language, row.contactId, row.wordTarget]);

/** Keeps `text` as the newest version unless blank or equal to it; at most LETTER_VERSIONS stay. */
async function snapshot(tx: Tx, documentId: number, text: string): Promise<void> {
  const [previous] = await tx
    .select({ text: coverLetterVersions.text })
    .from(coverLetterVersions)
    .where(eq(coverLetterVersions.letterId, documentId))
    .orderBy(desc(coverLetterVersions.createdAt), desc(coverLetterVersions.id))
    .limit(1);
  if (!text.trim() || previous?.text === text) return;
  await tx.insert(coverLetterVersions).values({ letterId: documentId, text });
  const keep = await tx
    .select({ id: coverLetterVersions.id })
    .from(coverLetterVersions)
    .where(eq(coverLetterVersions.letterId, documentId))
    .orderBy(desc(coverLetterVersions.createdAt), desc(coverLetterVersions.id))
    .limit(limit("LETTER_VERSIONS"));
  await tx.delete(coverLetterVersions).where(
    and(
      eq(coverLetterVersions.letterId, documentId),
      notInArray(
        coverLetterVersions.id,
        keep.map((row) => row.id),
      ),
    ),
  );
}

const pick = <T extends object>(fields: T): EditorFields =>
  Object.fromEntries(Object.entries(fields).filter(([name]) => EDITOR_KEYS.includes(name))) as EditorFields;

const limits = () => [limit("LETTER"), limit("TEXT")] as const;

/**
 * Autosave and "Speichern". Answers the saved document; `full` when the contact changed (the mail drafts depend on
 * it, so the page reloads everything).
 */
export async function saveDocument(
  ctx: Ctx,
  jobId: number,
  input: unknown,
): Promise<{ document: JobDocument; full: boolean; notice: string }> {
  const fields = parse(saveInput(...limits()), input);
  const full = await ctx.db.transaction(async (tx) => {
    const job = await ownedJob(tx, ctx, jobId);
    const document = await lockedDocument(tx, jobId, fields.id);
    checkTitle(fields, document.kind, job.title);
    const saved = await saveEditor(tx, ctx, job, document, pick(fields));
    return saved.contactId !== document.contactId || (document.text.trim() === "") !== (saved.text.trim() === "");
  });
  return { document: await oneDocument(ctx.db, ctx, jobId, fields.id), full, notice: SAVED };
}

/** A finished request with this key: its stored result (or a refusal for a key used otherwise). */
async function finished(ctx: Ctx, key: string, operation: string, payload: unknown): Promise<Outcome | null> {
  const [stored] = await ctx.db
    .select()
    .from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.userId, ctx.user.id), eq(idempotencyKeys.key, key)));
  if (!stored) return null;
  if (stored.operation !== operation || stored.fingerprint !== fingerprint(payload))
    throw ValidationError.of("request_id", OTHER_REQUEST);
  return replay(ctx, stored.result as Outcome);
}

/** A stored outcome, said again: its document may be gone by now. */
async function replay(ctx: Ctx, stored: Outcome): Promise<Outcome> {
  if (stored.selected) {
    const [row] = await ctx.db
      .select({ id: coverLetters.id })
      .from(coverLetters)
      .where(eq(coverLetters.id, stored.selected));
    if (!row) return { selected: null, notice: DOCUMENT_GONE, replayed: true };
  }
  return { ...stored, replayed: true };
}

const CONFLICT = { field: "request_id", message: OTHER_REQUEST };

/**
 * An AI request's attempt: the document's state right after the request saved its editor, kept under a key derived
 * from the request's own. `idempotency_keys` only knows finished requests, so this is how a retry of a failed or lost
 * one is recognised.
 */
function attemptKey(key: string): string {
  const hex = createHash("sha256").update(`${key}:attempt`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * A retry of an unfinished AI request carries the editor as it was then. When the draft changed since (the user typed
 * after the failure), saving that older editor would overwrite the newer text: refused.
 */
async function checkRetry(tx: Tx, ctx: Ctx, key: string | undefined, current: Row): Promise<void> {
  if (!key) return;
  const [attempt] = await tx
    .select({ fingerprint: idempotencyKeys.fingerprint })
    .from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.userId, ctx.user.id), eq(idempotencyKeys.key, attemptKey(key))));
  if (attempt && attempt.fingerprint !== editorPrint(current))
    throw ValidationError.of("draft_conflict", DRAFT_CONFLICT);
}

/** Records the attempt (see attemptKey) with the document's state after the editor was saved. */
async function recordAttempt(tx: Tx, ctx: Ctx, key: string | undefined, operation: string, row: Row): Promise<void> {
  if (!key) return;
  const print = editorPrint(row);
  await tx
    .insert(idempotencyKeys)
    .values({
      userId: ctx.user.id,
      key: attemptKey(key),
      operation: `${operation}.try`.slice(0, 40),
      fingerprint: print,
    })
    .onConflictDoUpdate({ target: [idempotencyKeys.userId, idempotencyKeys.key], set: { fingerprint: print } });
}

/** "+ Dokument": empty, Duplizieren, Aus Vorlage, or a free text from a mail draft ("Oder mit Vorlage"). */
export async function createDocument(ctx: Ctx, jobId: number, input: unknown): Promise<Outcome> {
  const fields = parse(createInput, input);
  const { request_id: key, ...rest } = fields;
  const { result, replayed } = await idempotent<Outcome>(
    ctx,
    { key, operation: "documents.create", payload: { job: jobId, ...rest } },
    async (tx) => {
      const job = await ownedJob(tx, ctx, jobId, { lock: true });
      let values: Partial<typeof coverLetters.$inferInsert> = { kind: fields.kind };
      if (fields.copy_of) {
        const [source] = await tx
          .select()
          .from(coverLetters)
          .where(and(eq(coverLetters.id, fields.copy_of), eq(coverLetters.jobId, jobId)));
        if (!source) throw new NotFoundError();
        values = {
          kind: source.kind,
          title: source.title,
          language: source.language,
          text: source.text,
          contactId: source.contactId,
          outline: source.outline,
          wordTarget: source.wordTarget,
        };
      } else if (fields.template) {
        const [template] = await tx
          .select()
          .from(letterTemplates)
          .where(and(eq(letterTemplates.id, fields.template), eq(letterTemplates.ownerId, ctx.user.id)));
        if (!template) throw new NotFoundError();
        values = { kind: template.kind, text: template.text };
      } else if (fields.kind === "text" && fields.starter) {
        const draft = (await draftsFor(tx, ctx, job)).find((item) => item.key === fields.starter);
        if (!draft) throw errorOf("Diese Vorlage ist nicht verfügbar.");
        values = { kind: "text", title: draft.subject.slice(0, 200), text: draft.body };
      }
      const [{ n }] = (await tx.select({ n: count() }).from(coverLetters).where(eq(coverLetters.jobId, jobId))) as [
        { n: number },
      ];
      checkCount(n, "DOCUMENTS_PER_JOB", "Dokumente pro Stelle");
      const [row] = await tx
        .insert(coverLetters)
        .values({ jobId, ...values })
        .returning({ id: coverLetters.id });
      return { selected: row!.id, notice: fields.copy_of ? "Kopie erstellt" : "Dokument erstellt" };
    },
    { conflict: CONFLICT },
  );
  const outcome = replayed ? await replay(ctx, result) : result;
  if (!replayed) await notify(ctx.db, { userId: ctx.user.id, topic: "job", id: jobId });
  return outcome;
}

/** The mail drafts of the job: addressed to the letter's contact, else the first with an address. */
async function draftsFor(tx: Tx, ctx: Ctx, job: OwnedJob) {
  const who = await writer(tx, ctx);
  const people = await jobContacts(tx, job.id);
  const [letter] = await tx
    .select({ contactId: coverLetters.contactId })
    .from(coverLetters)
    .where(and(eq(coverLetters.jobId, job.id), eq(coverLetters.kind, "letter")))
    .orderBy(asc(coverLetters.id))
    .limit(1);
  const first = letter?.contactId ? people.filter((person) => person.id === letter.contactId) : [];
  return mailDrafts(job, who.name, [...first, ...people]).drafts;
}

export async function deleteDocument(ctx: Ctx, jobId: number, input: unknown): Promise<Outcome> {
  const fields = parse(deleteInput, input);
  await ctx.db.transaction(async (tx) => {
    await ownedJob(tx, ctx, jobId);
    await lockedDocument(tx, jobId, fields.id);
    await tx.delete(coverLetters).where(eq(coverLetters.id, fields.id));
    await notify(tx, { userId: ctx.user.id, topic: "job", id: jobId });
  });
  return { selected: null, notice: "Dokument gelöscht" };
}

/** "Frühere Fassung wiederherstellen": the current text becomes a version, the chosen one comes back. */
export async function restoreVersion(ctx: Ctx, jobId: number, input: unknown): Promise<Outcome> {
  const fields = parse(restoreInput(...limits()), input);
  await ctx.db.transaction(async (tx) => {
    const job = await ownedJob(tx, ctx, jobId);
    const document = await lockedDocument(tx, jobId, fields.id);
    checkTitle(fields, document.kind, job.title);
    const saved = await saveEditor(tx, ctx, job, document, pick(fields));
    const [version] = await tx
      .select()
      .from(coverLetterVersions)
      .where(and(eq(coverLetterVersions.id, fields.version), eq(coverLetterVersions.letterId, document.id)));
    if (!version) throw new NotFoundError();
    await snapshot(tx, document.id, saved.text);
    await tx
      .update(coverLetters)
      .set({ text: version.text, updatedAt: new Date() })
      .where(eq(coverLetters.id, document.id));
  });
  return { selected: fields.id, notice: "Version wiederhergestellt" };
}

/** "Als Vorlage speichern": the document's text under a name, for "Aus Vorlage" on every job. */
export async function saveTemplate(ctx: Ctx, jobId: number, input: unknown): Promise<Outcome> {
  const fields = parse(saveTemplateInput, input);
  const name = await ctx.db.transaction(async (tx) => {
    const job = await ownedJob(tx, ctx, jobId);
    // The saved text: the editor flushes its autosave before every command.
    const document = await lockedDocument(tx, jobId, fields.id);
    if (!document.text.trim()) throw errorOf("Eine leere Seite lässt sich nicht als Vorlage speichern.");
    // One count at a time per user.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, ctx.user.id)).for("no key update");
    const [{ n }] = (await tx
      .select({ n: count() })
      .from(letterTemplates)
      .where(eq(letterTemplates.ownerId, ctx.user.id))) as [{ n: number }];
    checkCount(n, "LETTER_TEMPLATES", "Vorlagen");
    const typed = (fields.template_name ?? "").split(/\s+/).filter(Boolean).join(" ");
    const name = (typed || `${displayTitle(document)} (${job.company || job.title})`.slice(0, 120)).slice(0, 120);
    await tx.insert(letterTemplates).values({ ownerId: ctx.user.id, name, kind: document.kind, text: document.text });
    return name;
  });
  return { selected: fields.id, notice: `Als Vorlage „${name}“ gespeichert` };
}

export async function deleteTemplate(ctx: Ctx, jobId: number, input: unknown): Promise<Outcome> {
  const fields = parse(deleteTemplateInput, input);
  await ownedJob(ctx.db, ctx, jobId);
  const gone = await ctx.db
    .delete(letterTemplates)
    .where(and(eq(letterTemplates.id, fields.template), eq(letterTemplates.ownerId, ctx.user.id)))
    .returning({ id: letterTemplates.id });
  if (!gone.length) throw new NotFoundError();
  const id = (input as { id?: unknown })?.id;
  return { selected: typeof id === "string" && /^\d{1,15}$/.test(id) ? Number(id) : null, notice: "Vorlage gelöscht" };
}

/** What the letter prompts are given about the job and the applicant; the
 *  interview preparation (features/interview/tasks.ts) uses it too. */
export async function writingContext(ctx: Ctx, job: OwnedJob, who: Writer): Promise<WritingContext> {
  const profile = await cvProfile(ctx.db, who);
  const mmYyyy = (day: string) => formatDay(day).slice(3);
  let experience = profile.experiences
    .map((e) =>
      e.end
        ? `- ${e.title}, ${e.company} (${mmYyyy(e.start)} bis ${mmYyyy(e.end)}): ${e.description}`
        : `- ${e.title}, ${e.company} (seit ${mmYyyy(e.start)}): ${e.description}`,
    )
    .join("\n");
  const education = profile.educations
    .map(
      (e) =>
        `- ${e.degree || "Ausbildung"}, ${e.institution}` +
        (e.end ? ` (bis ${mmYyyy(e.end)})` : e.start ? ` (seit ${mmYyyy(e.start)})` : "") +
        (e.description ? `: ${e.description}` : ""),
    )
    .join("\n");
  if (education) experience = `${experience}\n\nEducation:\n${education}`.trim();
  return {
    title: job.title,
    company: job.company,
    posting: (await posting(ctx.db, job.id)) || job.title,
    experience,
    skills: who.skills.join(", "),
    style: who.writingStyle,
    styleNotes: who.writingNotes,
  };
}

type AiOperation = "generate" | "rewrite" | "paragraph";

/** Turns what may go wrong around an AI request into the editor's messages. */
async function guarded<T>(run: () => Promise<T>, fallback = NOT_SAVED): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ValidationError || error instanceof NotFoundError) throw error;
    if (error instanceof NoAiError || error instanceof DocumentError) throw errorOf(error.message);
    console.warn("document AI request failed", describeAiError(error));
    throw errorOf(fallback);
  }
}

/** The prepared request: the saved document, what to send, and how to apply the answer. */
interface Prepared {
  row: Row;
  print: string;
  run: () => Promise<string>;
  /** The outline after the AI text replaced the document. */
  outline?: (current: string[]) => string[];
}

/** "Entwurf schreiben", "Mit KI umschreiben" and the paragraph tools: one flow. */
async function aiCommand(
  ctx: Ctx,
  jobId: number,
  operation: AiOperation,
  fields: z.output<ReturnType<typeof aiInput>> | z.output<ReturnType<typeof paragraphInput>>,
): Promise<Outcome> {
  const { request_id: key, ...rest } = fields;
  const payload = { job: jobId, operation, ...rest };
  const name = `documents.${operation}`;
  const done = await finished(ctx, key, name, payload);
  if (done) return done;

  const prepared = await guarded(async (): Promise<Prepared> => {
    // The submitted editor first, in its own transaction: a provider failure cannot discard it.
    const { job, row, selection } = await ctx.db.transaction(async (tx) => {
      const job = await ownedJob(tx, ctx, jobId);
      const document = await lockedDocument(tx, jobId, fields.id);
      checkTitle(fields, document.kind, job.title);
      let selection: [number, number] | null = null;
      if (operation === "rewrite") {
        const asked = fields as z.output<ReturnType<typeof aiInput>>;
        const marked = [asked.selection_start, asked.selection_end, asked.selection_text, asked.selection_instruction];
        if (marked.some((value) => value !== undefined)) {
          if (asked.text === undefined || asked.selection_start === undefined || asked.selection_end === undefined)
            throw errorOf("Bitte markiere die Passage im aktuellen Text erneut.");
          selection = readSelection(asked.text, {
            start: asked.selection_start,
            end: asked.selection_end,
            text: asked.selection_text ?? "",
          });
        }
      }
      await checkRetry(tx, ctx, key, document);
      const row = await saveEditor(tx, ctx, job, document, pick(fields));
      await recordAttempt(tx, ctx, key, name, row);
      return { job, row, selection };
    });
    const who = await writer(ctx.db, ctx);
    const words = wordTarget(row, who.writingNotes);
    const before = row.text;
    const print = editorPrint(row);
    const base = { row, print };
    if (operation === "generate") {
      if (row.kind !== "letter") throw new DocumentError("Einen KI-Entwurf gibt es nur für das Motivationsschreiben.");
      const context = await writingContext(ctx, job, who);
      const people = row.contactId ? await jobContacts(ctx.db, jobId) : [];
      const person = people.find((item) => item.id === row.contactId);
      const contact = person ? [contactLabel(person), person.role].filter(Boolean).join(", ") : "";
      return {
        ...base,
        run: async () =>
          fillName(
            await coverLetter(ctx, {
              jobId,
              context,
              language: row.language,
              words,
              name: who.name ? NAME : "",
              contact,
            }),
            who.name,
          ),
        outline: () => Object.keys(PARTS),
      };
    }
    if (operation === "rewrite") {
      if (!before.trim()) throw new DocumentError("Zum Umschreiben braucht es erst einen Text.");
      const settings = {
        title: job.title,
        company: job.company,
        style: who.writingStyle,
        styleNotes: who.writingNotes,
        language: row.language,
        words,
      };
      if (!selection)
        return {
          ...base,
          run: async () => fillName(await rewriteLetter(ctx, jobId, hideName(before, who.name), settings), who.name),
        };
      const [start, end] = selection;
      return {
        ...base,
        run: async () => {
          const part = fillName(
            await rewriteLetter(ctx, jobId, hideName(before.slice(start, end), who.name), {
              ...settings,
              words: null,
              selection: true,
              instruction: ((fields as { selection_instruction?: string }).selection_instruction ?? "").trim(),
            }),
            who.name,
          );
          if (!part.trim()) throw new DocumentError("Die KI hat keine umgeschriebene Passage zurückgegeben.");
          return before.slice(0, start) + part + before.slice(end);
        },
      };
    }
    // paragraph
    const paragraph = fields as z.output<ReturnType<typeof paragraphInput>>;
    if (row.kind !== "letter") throw new DocumentError("Absätze mit KI gibt es nur im Motivationsschreiben.");
    const spans = paragraphSpans(before);
    const mode = paragraph.mode as ParagraphMode;
    const index = paragraph.paragraph ?? 0;
    if (isParagraphTask(mode)) {
      const span = spans[index];
      const sent = (paragraph.paragraph_text ?? "").replaceAll("\r\n", "\n").trim();
      if (!span || before.slice(...span).replaceAll("\r\n", "\n") !== sent)
        throw errorOf("Der Absatz passt nicht mehr zum Text. Bitte setze den Cursor erneut hinein.");
    }
    let evidence = null;
    if (mode === "evidence") {
      evidence = (await evidenceItems(ctx.db, jobId)).find((item) => item.name === paragraph.evidence) ?? null;
      if (!evidence) throw new DocumentError("Diesen Beleg gibt es im Profil-Abgleich nicht mehr.");
    }
    const part = (paragraph.part ?? "anrede") as LetterPart;
    const task = paragraphTask(mode, spans.length, { index, part, evidence });
    const context = await writingContext(ctx, job, who);
    return {
      ...base,
      run: async () => {
        const answer = await editParagraph(ctx, {
          jobId,
          context,
          language: row.language,
          words,
          task,
          paragraphs: spans.map(([a, b]) => hideName(before.slice(a, b), who.name)),
        });
        const text = fillName(String(answer.text ?? ""), who.name).trim();
        return spliceParagraph(before, mode, { ...answer, text }, { index });
      },
      outline: mode === "part" ? (current) => canonicalOutline([...current, part]) : undefined,
    };
  });

  return guarded(async () => {
    const generated = await prepared.run();
    if (typeof generated !== "string" || !generated.trim())
      throw new DocumentError("Die KI hat keinen Text zurückgegeben.");
    if (generated.length > limit("LETTER")) throw new DocumentError(tooLong("Das Dokument", limit("LETTER")));
    const { result, replayed } = await idempotent<Outcome>(
      ctx,
      { key, operation: name, payload },
      async (tx) => {
        const current = await lockedDocument(tx, jobId, prepared.row.id);
        if (editorPrint(current) !== prepared.print) {
          await snapshot(tx, current.id, generated);
          return { selected: current.id, notice: KEPT_NEWER };
        }
        await snapshot(tx, current.id, prepared.row.text);
        await tx
          .update(coverLetters)
          .set({
            text: generated,
            outline: prepared.outline ? prepared.outline(current.outline) : current.outline,
            updatedAt: new Date(),
          })
          .where(eq(coverLetters.id, current.id));
        await notify(tx, { userId: ctx.user.id, topic: "job", id: jobId });
        return { selected: current.id, notice: AI_WRITTEN };
      },
      { conflict: CONFLICT },
    );
    return replayed ? replay(ctx, result) : result;
  });
}

export async function generateDocument(ctx: Ctx, jobId: number, input: unknown): Promise<Outcome> {
  return aiCommand(ctx, jobId, "generate", parse(aiInput(...limits()), input));
}

export async function rewriteDocument(ctx: Ctx, jobId: number, input: unknown): Promise<Outcome> {
  return aiCommand(ctx, jobId, "rewrite", parse(aiInput(...limits()), input));
}

export async function editDocumentParagraph(ctx: Ctx, jobId: number, input: unknown): Promise<Outcome> {
  return aiCommand(ctx, jobId, "paragraph", parse(paragraphInput(...limits()), input));
}

// The tailored CV. The record is created on its first change.

async function cvRow(tx: Tx, ctx: Ctx, job: OwnedJob) {
  const [existing] = await tx.select().from(tailoredCvs).where(eq(tailoredCvs.jobId, job.id)).for("update");
  if (existing) return existing;
  const language = await guessLanguage(tx, job.id);
  await tx.insert(tailoredCvs).values({ jobId: job.id, language }).onConflictDoNothing();
  const [row] = await tx.select().from(tailoredCvs).where(eq(tailoredCvs.jobId, job.id)).for("update");
  return row!;
}

/** "Länge", "Sprache", "Vorlage", "Eigene PDF stattdessen": saved at once; no upload, no `use_upload`. */
export async function saveCvSettings(ctx: Ctx, jobId: number, input: unknown): Promise<{ notice: string }> {
  const fields = parse(cvSettingsInput, input);
  await ctx.db.transaction(async (tx) => {
    const job = await ownedJob(tx, ctx, jobId);
    const row = await cvRow(tx, ctx, job);
    const who = await writer(tx, ctx);
    const useUpload = (fields.use_upload ?? row.useUpload) && Boolean(who.cvPath);
    await tx
      .update(tailoredCvs)
      .set({
        layout: fields.layout ?? row.layout,
        length: fields.length ?? row.length,
        language: fields.language ?? row.language,
        useUpload,
        updatedAt: new Date(),
      })
      .where(eq(tailoredCvs.id, row.id));
    await notify(tx, { userId: ctx.user.id, topic: "job", id: jobId });
  });
  return { notice: SAVED };
}

/** Keeps or drops one change of the tailoring. */
export async function toggleCvChange(ctx: Ctx, jobId: number, input: unknown): Promise<{ notice: string }> {
  const fields = parse(cvToggleInput, input);
  await ctx.db.transaction(async (tx) => {
    const job = await ownedJob(tx, ctx, jobId);
    const row = await cvRow(tx, ctx, job);
    const changes = row.changes.map((change) => ({ ...change }));
    const change = changes.find((item) => item.key === fields.key);
    if (!change) throw ValidationError.of("key", "Diese Änderung gibt es nicht mehr.");
    change.applied = !change.applied;
    await tx.update(tailoredCvs).set({ changes, updatedAt: new Date() }).where(eq(tailoredCvs.id, row.id));
    await notify(tx, { userId: ctx.user.id, topic: "job", id: jobId });
  });
  return { notice: SAVED };
}

/** "Für diese Stelle anpassen": the AI reweights the profile's CV; a failure leaves the CV as it was. */
export async function tailorJobCv(ctx: Ctx, jobId: number): Promise<{ notice: string }> {
  const { job, row } = await ctx.db.transaction(async (tx) => {
    const job = await ownedJob(tx, ctx, jobId);
    return { job, row: await cvRow(tx, ctx, job) };
  });
  await guarded(async () => {
    const who = await writer(ctx.db, ctx);
    const base = profileCv(await cvProfile(ctx.db, who), row.language as CvLanguage);
    if (!base.experience.length && !base.education.length && !base.skills.length)
      throw new DocumentError(PROFILE_EMPTY);
    const raw = await tailorCv(ctx, {
      jobId,
      title: job.title,
      company: job.company,
      posting: (await posting(ctx.db, jobId)) || job.title,
      material: material(base),
      language: row.language,
      length: row.length,
    });
    const data = clean(raw, base);
    const changes = changesFor(data, base, raw.reasons);
    await ctx.db.transaction(async (tx) => {
      await tx.update(tailoredCvs).set({ data, changes, updatedAt: new Date() }).where(eq(tailoredCvs.id, row.id));
      await notify(tx, { userId: ctx.user.id, topic: "job", id: jobId });
    });
  }, TAILOR_FAILED);
  return { notice: TAILORED };
}

// Start's follow-up mails.

export interface FollowUpDraft {
  /** The saved document on the job page. */
  url: string;
  text: string;
  subject: string;
  /** The first contact's e-mail address, if any. */
  to: string;
  /** A repeated request answered with the draft written before (no AI call). */
  replayed?: boolean;
}

async function followUpDraftOf(ctx: Ctx, job: OwnedJob, document: Row): Promise<FollowUpDraft> {
  const people = await jobContacts(ctx.db, job.id);
  const own = people.filter((person) => person.id === document.contactId);
  return {
    url: `/jobs/${job.id}?doc=${document.id}#kommunikation`,
    text: document.text,
    subject: job.title ? `Nachfrage zu meiner Bewerbung als ${job.title}` : "Nachfrage zu meiner Bewerbung",
    to: [...own, ...people].find((person) => person.email)?.email ?? "",
  };
}

/**
 * A short follow-up mail for an unanswered application, written by the AI and saved as a free text of the job. A
 * repeated request opens the draft written before instead of paying again.
 */
export async function draftFollowUp(ctx: Ctx, jobId: number): Promise<FollowUpDraft> {
  const job = await ownedJob(ctx.db, ctx, jobId);
  const [existing] = await ctx.db
    .select()
    .from(coverLetters)
    .where(and(eq(coverLetters.jobId, jobId), eq(coverLetters.kind, "text"), eq(coverLetters.title, FOLLOW_UP_TITLE)))
    .orderBy(asc(coverLetters.id));
  const written = existing?.text ? existing : null;
  if (written) return { ...(await followUpDraftOf(ctx, job, written)), replayed: true };
  const [{ n }] = (await ctx.db.select({ n: count() }).from(coverLetters).where(eq(coverLetters.jobId, jobId))) as [
    { n: number },
  ];
  checkCount(n, "DOCUMENTS_PER_JOB", "Dokumente pro Stelle");
  const [contact] = await jobContacts(ctx.db, jobId);
  const who = await writer(ctx.db, ctx);
  let text: string;
  try {
    text = (
      await followUpMail(ctx, jobId, {
        title: job.title,
        company: job.company,
        applied: job.applicationDate ? formatDay(job.applicationDate) : "",
        contact: contact ? [contactLabel(contact), contact.role].filter(Boolean).join(", ") : "",
        name: who.name,
        style: who.writingStyle,
        styleNotes: who.writingNotes,
      })
    ).trim();
  } catch (error) {
    if (error instanceof NoAiError) throw errorOf(error.message);
    console.warn("follow-up draft failed", describeAiError(error));
    throw errorOf("Die Nachfrage konnte nicht entworfen werden. Bitte versuche es erneut.");
  }
  if (!text) throw errorOf("Die KI hat keinen Text geliefert. Bitte versuche es erneut.");
  const document = await ctx.db.transaction(async (tx) => {
    await ownedJob(tx, ctx, jobId, { lock: true });
    const [{ n }] = (await tx.select({ n: count() }).from(coverLetters).where(eq(coverLetters.jobId, jobId))) as [
      { n: number },
    ];
    checkCount(n, "DOCUMENTS_PER_JOB", "Dokumente pro Stelle");
    const [row] = await tx
      .insert(coverLetters)
      .values({ jobId, kind: "text", title: FOLLOW_UP_TITLE, text, contactId: contact?.id ?? null })
      .returning();
    await notify(tx, { userId: ctx.user.id, topic: "job", id: jobId });
    return row!;
  });
  return followUpDraftOf(ctx, job, document);
}

export { berlinToday };
