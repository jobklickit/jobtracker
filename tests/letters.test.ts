// Documents on the job page:
// reading, saving, creating with limits and retries,
// versions, templates, the AI tools against the fake model, the downloads, the tailored CV and Start's follow-up.
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Cookies } from "@sveltejs/kit";
import { strFromU8, unzipSync } from "fflate";
import { and, eq, isNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encryptSecret } from "../src/lib/server/ai/crypto.ts";
import { removeFakeModel, useFakeModel, type FakeModel } from "../src/lib/server/ai/fake.ts";
import * as t from "../src/lib/server/db/schema/index.ts";
import { NotFoundError, ValidationError } from "../src/lib/server/errors.ts";
import {
  AI_WRITTEN,
  createDocument,
  deleteDocument,
  deleteTemplate,
  draftFollowUp,
  editDocumentParagraph,
  generateDocument,
  KEPT_NEWER,
  DRAFT_CONFLICT,
  NOT_SAVED,
  OTHER_REQUEST,
  PROFILE_EMPTY,
  restoreVersion,
  rewriteDocument,
  saveCvSettings,
  saveDocument,
  saveTemplate,
  TAILOR_FAILED,
  TAILORED,
  tailorJobCv,
  toggleCvChange,
} from "../src/lib/server/features/documents/commands.ts";
import { cvPdf, documentDocx, documentPdf, PDF_ONLY_LETTERS } from "../src/lib/server/features/documents/files.ts";
import { jobDocuments } from "../src/lib/server/features/documents/queries.ts";
import { disposition } from "../src/lib/server/features/documents/http.ts";
import { actions } from "../src/routes/(app)/jobs/[id]/documents/+page.server.ts";
import { GET as pdfRoute } from "../src/routes/(app)/jobs/[id]/documents/[doc]/pdf/+server.ts";
import { createJob, createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

type User = Awaited<ReturnType<typeof createUser>>;
let fake: FakeModel;
const ENV = ["SHARED_LLM_FREE_TOKENS", "AI_CALLS_PER_HOUR", "LIMIT_DOCUMENTS_PER_JOB", "LIMIT_LETTER_TEMPLATES"];
const saved = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));

beforeEach(() => {
  process.env.SHARED_LLM_FREE_TOKENS = "1000000";
  delete process.env.AI_CALLS_PER_HOUR;
  fake = useFakeModel();
});
afterEach(() => {
  removeFakeModel();
  for (const name of ENV) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

async function sharedModel() {
  const values = { provider: "mistral", model: "shared", apiKey: encryptSecret("k") };
  const updated = await db.update(t.llmSettings).set(values).where(isNull(t.llmSettings.userId)).returning();
  if (!updated.length) await db.insert(t.llmSettings).values(values);
}

async function errorsOf(promise: Promise<unknown>): Promise<Record<string, string[]>> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ValidationError) return error.fields;
    throw error;
  }
  throw new Error("expected a ValidationError");
}

async function setup({ ai = true, name = ["Max", "Müßig"] as [string, string] } = {}) {
  if (ai) await sharedModel();
  const user = await createUser({ firstName: name[0], lastName: name[1] });
  await db.insert(t.profiles).values({
    userId: user.id,
    city: "Tübingen",
    postalCode: "72070",
    email: "max@example.com",
    skills: ["Python", "SQL"],
  });
  const job = await createJob(user, { title: "Data Engineer", company: "Erbe", location: "Tübingen" });
  return { user, job, ctx: ctxFor(user) };
}

async function letter(jobId: number, fields: Partial<typeof t.coverLetters.$inferInsert> = {}) {
  const [row] = await db
    .insert(t.coverLetters)
    .values({ jobId, kind: "letter", ...fields })
    .returning();
  return row!;
}

const stored = async (id: number) => (await db.select().from(t.coverLetters).where(eq(t.coverLetters.id, id)))[0];
const versions = async (id: number) =>
  (await db.select().from(t.coverLetterVersions).where(eq(t.coverLetterVersions.letterId, id))).map((v) => v.text);

describe("reading", () => {
  it("lists the job's documents with versions, settings and drafts, without calling the AI", async () => {
    const { user, job, ctx } = await setup();
    const [person] = await db
      .insert(t.contacts)
      .values({ jobId: job.id, salutation: "Frau", name: "Eva Schmidt", role: "HR", email: "eva@erbe.de" })
      .returning();
    const first = await letter(job.id, { text: "Hallo", contactId: person!.id, language: "en" });
    const second = await letter(job.id, { kind: "text", title: "Notiz an mich" });
    await db.insert(t.coverLetterVersions).values({ letterId: first.id, text: "alt" });
    const other = await createUser();
    await createJob(other);
    await db.insert(t.letterTemplates).values({ ownerId: user.id, name: "Meine", kind: "letter", text: "a\n\n  b" });

    const data = await jobDocuments(ctx, job.id, { doc: String(second.id) });
    expect(fake.calls).toEqual([]);
    expect(data.documents.map((d) => [d.id, d.label, d.mailSubject])).toEqual([
      [first.id, "Motivationsschreiben", "Application for Data Engineer"],
      [second.id, "Notiz an mich", "Notiz an mich"],
    ]);
    expect(data.documents[0]!.versions.map((v) => v.text)).toEqual(["alt"]);
    expect(data.selected).toBe(second.id);
    expect(data.sender).toMatchObject({ name: "Max Müßig", city: "Tübingen" });
    expect(data.savedTemplates).toEqual([expect.objectContaining({ name: "Meine", preview: "a b" })]);
    expect(data.starters.length).toBeGreaterThan(0);
    expect(data.canGenerate).toBe(true);
    expect(data.cv.cv.name).toBe("Max Müßig");
    expect(data.tailoredCv).toBeNull();

    expect((await jobDocuments(ctx, job.id)).selected).toBe(first.id);
    expect((await jobDocuments(ctx, job.id, { doc: "cv" })).cvOpen).toBe(true);
    await expect(jobDocuments(ctxFor(other), job.id)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("saving", () => {
  it("saves the editor and the writing settings, normalising an automatic subject and the outline", async () => {
    const { user, job, ctx } = await setup();
    const doc = await letter(job.id);
    const result = await saveDocument(ctx, job.id, {
      id: String(doc.id),
      text: "Sehr geehrte Damen und Herren,",
      title: "Bewerbung als Data Engineer",
      language: "de",
      outline: "schluss,anrede",
      word_target: "250",
      writing_style: "locker",
      letter_font: "Libertinus Serif",
    });
    expect(result.notice).toBe("Gespeichert");
    expect(result.document).toMatchObject({ title: "", outline: ["anrede", "schluss"], wordTarget: 250 });
    expect(await versions(doc.id)).toEqual([]);
    const [profile] = await db.select().from(t.profiles).where(eq(t.profiles.userId, user.id));
    expect(profile).toMatchObject({ writingStyle: "locker", letterFont: "Libertinus Serif" });
  });

  it("rejects bad or foreign fields without changing anything", async () => {
    const { job, ctx } = await setup();
    const doc = await letter(job.id, { text: "bleibt" });
    expect(
      await errorsOf(saveDocument(ctx, job.id, { id: String(doc.id), text: "neu", language: "xx" })),
    ).toHaveProperty("language");
    const other = await setup();
    const [foreign] = await db.insert(t.contacts).values({ jobId: other.job.id, name: "Fremd" }).returning();
    await expect(
      saveDocument(ctx, job.id, { id: String(doc.id), text: "neu", contact: String(foreign!.id) }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(saveDocument(other.ctx, job.id, { id: String(doc.id), text: "neu" })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(saveDocument(ctx, job.id, { id: "999999999", text: "neu" })).rejects.toBeInstanceOf(NotFoundError);
    expect((await stored(doc.id))!.text).toBe("bleibt");
    expect(await db.select().from(t.coverLetters).where(eq(t.coverLetters.jobId, job.id))).toHaveLength(1);
  });

  it("keeps a long automatic subject, refuses a long custom one", async () => {
    const { job, ctx } = await setup();
    await db
      .update(t.jobs)
      .set({ title: "X".repeat(250) })
      .where(eq(t.jobs.id, job.id));
    const doc = await letter(job.id);
    const saved = await saveDocument(ctx, job.id, { id: String(doc.id), title: `Bewerbung als ${"X".repeat(250)}` });
    expect(saved.document.title).toBe("");
    expect(await errorsOf(saveDocument(ctx, job.id, { id: String(doc.id), title: "Y".repeat(201) }))).toMatchObject({
      title: [expect.any(String)],
    });
  });
});

describe("creating", () => {
  it("creates, copies, uses a template or a mail draft; a retry replays; the limit counts", async () => {
    process.env.LIMIT_DOCUMENTS_PER_JOB = "3";
    const { user, job, ctx } = await setup();
    const key = randomUUID();
    const made = await createDocument(ctx, job.id, { request_id: key, kind: "letter" });
    expect(made.notice).toBe("Dokument erstellt");
    expect(await createDocument(ctx, job.id, { request_id: key, kind: "letter" })).toMatchObject({
      selected: made.selected,
      replayed: true,
    });
    expect(await errorsOf(createDocument(ctx, job.id, { request_id: key, kind: "text" }))).toEqual({
      request_id: [OTHER_REQUEST],
    });
    await db
      .update(t.coverLetters)
      .set({ text: "Original", language: "en", wordTarget: 200, outline: ["anrede"] })
      .where(eq(t.coverLetters.id, made.selected!));
    const copy = await createDocument(ctx, job.id, {
      request_id: randomUUID(),
      kind: "letter",
      copy_of: String(made.selected),
    });
    expect(copy.notice).toBe("Kopie erstellt");
    expect(await stored(copy.selected!)).toMatchObject({ text: "Original", language: "en", wordTarget: 200 });
    const [template] = await db
      .insert(t.letterTemplates)
      .values({ ownerId: user.id, name: "V", kind: "formal", text: "Vorlage" })
      .returning();
    const fromTemplate = await createDocument(ctx, job.id, {
      request_id: randomUUID(),
      kind: "letter",
      template: String(template!.id),
    });
    expect(await stored(fromTemplate.selected!)).toMatchObject({ kind: "formal", text: "Vorlage" });
    expect(await errorsOf(createDocument(ctx, job.id, { request_id: randomUUID(), kind: "letter" }))).toEqual({
      __all__: [expect.stringContaining("Dokumente pro Stelle")],
    });
    // A retry of a finished create still replays at the limit.
    expect((await createDocument(ctx, job.id, { request_id: key, kind: "letter" })).replayed).toBe(true);
  });

  it("starts a free text from a mail draft; an unknown one is refused", async () => {
    const { job, ctx } = await setup();
    const data = await jobDocuments(ctx, job.id);
    const starter = data.starters[0]!;
    const made = await createDocument(ctx, job.id, { request_id: randomUUID(), kind: "text", starter: starter.key });
    expect(await stored(made.selected!)).toMatchObject({ kind: "text", title: starter.subject });
    expect(
      await errorsOf(createDocument(ctx, job.id, { request_id: randomUUID(), kind: "text", starter: "gibtsnicht" })),
    ).toEqual({ __all__: ["Diese Vorlage ist nicht verfügbar."] });
  });

  it("a replay of a deleted document says so", async () => {
    const { job, ctx } = await setup();
    const key = randomUUID();
    const made = await createDocument(ctx, job.id, { request_id: key, kind: "letter" });
    expect(await deleteDocument(ctx, job.id, { id: String(made.selected) })).toMatchObject({
      notice: "Dokument gelöscht",
    });
    expect(await createDocument(ctx, job.id, { request_id: key, kind: "letter" })).toEqual({
      selected: null,
      notice: "Das Dokument wurde inzwischen gelöscht.",
      replayed: true,
    });
  });
});

describe("versions and templates", () => {
  it("restores a version, keeping the current text as one", async () => {
    const { job, ctx } = await setup();
    const doc = await letter(job.id, { text: "jetzt" });
    const [version] = await db.insert(t.coverLetterVersions).values({ letterId: doc.id, text: "früher" }).returning();
    const result = await restoreVersion(ctx, job.id, {
      id: String(doc.id),
      version: String(version!.id),
      text: "ungespeichert",
    });
    expect(result.notice).toBe("Version wiederhergestellt");
    expect((await stored(doc.id))!.text).toBe("früher");
    expect((await versions(doc.id)).sort()).toEqual(["früher", "ungespeichert"]);
  });

  it("saves and deletes templates per user, with a name and a limit", async () => {
    process.env.LIMIT_LETTER_TEMPLATES = "1";
    const { job, ctx } = await setup();
    const empty = await letter(job.id);
    expect(await errorsOf(saveTemplate(ctx, job.id, { id: String(empty.id) }))).toEqual({
      __all__: ["Eine leere Seite lässt sich nicht als Vorlage speichern."],
    });
    const doc = await letter(job.id, { text: "Text" });
    expect((await saveTemplate(ctx, job.id, { id: String(doc.id) })).notice).toBe(
      "Als Vorlage „Motivationsschreiben (Erbe)“ gespeichert",
    );
    expect(await errorsOf(saveTemplate(ctx, job.id, { id: String(doc.id), template_name: "x" }))).toEqual({
      __all__: [expect.stringContaining("Vorlagen")],
    });
    const [template] = await db.select().from(t.letterTemplates);
    const other = await setup();
    await expect(deleteTemplate(other.ctx, other.job.id, { template: String(template!.id) })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect((await deleteTemplate(ctx, job.id, { template: String(template!.id) })).notice).toBe("Vorlage gelöscht");
  });
});

describe("AI writing", () => {
  it("writes a draft with the name hidden, keeps the old text as a version, ticks every part, replays", async () => {
    const { job, ctx } = await setup();
    const doc = await letter(job.id, { text: "Mein alter Entwurf" });
    fake.answer({ text: "Sehr geehrte Damen und Herren,\n\n…\n\nMit freundlichen Grüßen\n[[NAME]]" });
    const key = randomUUID();
    const input = { request_id: key, id: String(doc.id), text: "Mein ungespeicherter Entwurf" };
    expect(await generateDocument(ctx, job.id, input)).toEqual({ selected: doc.id, notice: AI_WRITTEN });
    expect(fake.calls[0]!.prompt).toContain("[[NAME]]");
    expect(fake.calls[0]!.prompt).not.toContain("Müßig");
    const row = await stored(doc.id);
    expect(row!.text.endsWith("Max Müßig")).toBe(true);
    expect(row!.outline).toEqual(["anrede", "motivation", "qualifikation", "passung", "schluss"]);
    expect(await versions(doc.id)).toEqual(["Mein ungespeicherter Entwurf"]);
    expect(await generateDocument(ctx, job.id, input)).toMatchObject({ replayed: true });
    expect(fake.calls).toHaveLength(1);
  });

  it("a provider failure keeps the submitted draft and the key free for a retry", async () => {
    const { job, ctx } = await setup();
    const doc = await letter(job.id, { text: "alt" });
    fake.fail(new Error("down"));
    const input = { request_id: randomUUID(), id: String(doc.id), text: "neu getippt" };
    expect(await errorsOf(generateDocument(ctx, job.id, input))).toEqual({ __all__: [NOT_SAVED] });
    expect((await stored(doc.id))!.text).toBe("neu getippt");
    fake.answer({ text: "KI" });
    expect((await generateDocument(ctx, job.id, input)).notice).toBe(AI_WRITTEN);
  });

  it("a retry of a failed request is refused once the draft changed, and the stored draft stays", async () => {
    const { job, ctx } = await setup();
    const doc = await letter(job.id, { text: "alt" });
    fake.fail(new Error("down"));
    const input = { request_id: randomUUID(), id: String(doc.id), text: "vor der KI" };
    expect(await errorsOf(generateDocument(ctx, job.id, input))).toEqual({ __all__: [NOT_SAVED] });
    await saveDocument(ctx, job.id, { id: String(doc.id), text: "danach getippt" });
    fake.answer({ text: "KI" });
    expect(await errorsOf(generateDocument(ctx, job.id, input))).toEqual({ draft_conflict: [DRAFT_CONFLICT] });
    expect((await stored(doc.id))!.text).toBe("danach getippt");
    expect(fake.calls).toHaveLength(1);
    const fresh = { request_id: randomUUID(), id: String(doc.id), text: "danach getippt" };
    expect((await generateDocument(ctx, job.id, fresh)).notice).toBe(AI_WRITTEN);
  });

  it("a newer edit from another tab survives: the AI text becomes a version", async () => {
    const { job, ctx } = await setup();
    const doc = await letter(job.id, { text: "Start" });
    fake.respond(() => {
      void db.update(t.coverLetters).set({ text: "anderer Tab" }).where(eq(t.coverLetters.id, doc.id)).execute();
      return { text: "KI-Text" };
    });
    // The other tab's write lands while the model answers.
    const result = await generateDocument(ctx, job.id, { request_id: randomUUID(), id: String(doc.id) });
    expect(result.notice).toBe(KEPT_NEWER);
    expect((await stored(doc.id))!.text).toBe("anderer Tab");
    expect(await versions(doc.id)).toContain("KI-Text");
  });

  it("refuses what has no AI: a draft for a free text, a rewrite of nothing, no AI configured", async () => {
    const { job, ctx } = await setup();
    const text = await letter(job.id, { kind: "text", text: "x" });
    const empty = await letter(job.id);
    expect(await errorsOf(generateDocument(ctx, job.id, { request_id: randomUUID(), id: String(text.id) }))).toEqual({
      __all__: ["Einen KI-Entwurf gibt es nur für das Motivationsschreiben."],
    });
    expect(await errorsOf(rewriteDocument(ctx, job.id, { request_id: randomUUID(), id: String(empty.id) }))).toEqual({
      __all__: ["Zum Umschreiben braucht es erst einen Text."],
    });
    expect(fake.calls).toEqual([]);
  });

  it("rewrites only a selection, with UTF-16 offsets", async () => {
    const { job, ctx } = await setup();
    const before = "A 😀 eins. Zwei bleibt.";
    const doc = await letter(job.id, { text: before });
    fake.answer({ text: "EINS!" });
    const start = before.indexOf("eins.");
    await rewriteDocument(ctx, job.id, {
      request_id: randomUUID(),
      id: String(doc.id),
      text: before,
      selection_start: String(start),
      selection_end: String(start + 5),
      selection_text: "eins.",
      selection_instruction: "lauter",
    });
    expect((await stored(doc.id))!.text).toBe("A 😀 EINS! Zwei bleibt.");
    expect(fake.calls[0]!.prompt).toContain("Requested change for this passage: lauter");
    expect(
      await errorsOf(
        rewriteDocument(ctx, job.id, {
          request_id: randomUUID(),
          id: String(doc.id),
          text: before,
          selection_start: "0",
          selection_end: "3",
          selection_text: "falsch",
        }),
      ),
    ).toHaveProperty("__all__");
  });

  it("edits one paragraph; a stale one is refused; a missing part is inserted and ticked", async () => {
    const { job, ctx } = await setup();
    const doc = await letter(job.id, { text: "Anrede,\n\nErster Absatz.\n\nGrüße" });
    expect(
      await errorsOf(
        editDocumentParagraph(ctx, job.id, {
          request_id: randomUUID(),
          id: String(doc.id),
          mode: "shorter",
          paragraph: "1",
          paragraph_text: "Etwas anderes",
        }),
      ),
    ).toEqual({ __all__: ["Der Absatz passt nicht mehr zum Text. Bitte setze den Cursor erneut hinein."] });
    fake.answer({ paragraph: 1, insert: false, text: "Kurz." });
    await editDocumentParagraph(ctx, job.id, {
      request_id: randomUUID(),
      id: String(doc.id),
      mode: "shorter",
      paragraph: "1",
      paragraph_text: "Erster Absatz.\r\n",
    });
    expect((await stored(doc.id))!.text).toBe("Anrede,\n\nKurz.\n\nGrüße");
    fake.answer({ paragraph: 2, insert: true, text: "Ich passe gut." });
    await editDocumentParagraph(ctx, job.id, {
      request_id: randomUUID(),
      id: String(doc.id),
      mode: "part",
      part: "passung",
    });
    const row = await stored(doc.id);
    expect(row!.text).toBe("Anrede,\n\nKurz.\n\nIch passe gut.\n\nGrüße");
    expect(row!.outline).toEqual(["passung"]);
    expect(
      await errorsOf(
        editDocumentParagraph(ctx, job.id, {
          request_id: randomUUID(),
          id: String(doc.id),
          mode: "evidence",
          evidence: "SQL",
        }),
      ),
    ).toEqual({ __all__: ["Diesen Beleg gibt es im Profil-Abgleich nicht mehr."] });
  });
});

describe("downloads", () => {
  it("PDF for letters only, Word for every kind, owner-scoped", async () => {
    const { job, ctx } = await setup();
    const doc = await letter(job.id, { text: "Hallo\n\nGrüße" });
    const text = await letter(job.id, { kind: "text", title: "Notiz", text: "Freier Text" });
    const pdf = await documentPdf(ctx, job.id, doc.id);
    expect(pdf).toMatchObject({ name: "Anschreiben Erbe.pdf", inline: true });
    expect(Buffer.from(pdf.bytes.subarray(0, 4)).toString()).toBe("%PDF");
    expect(await errorsOf(documentPdf(ctx, job.id, text.id))).toEqual({ __all__: [PDF_ONLY_LETTERS] });
    const docx = await documentDocx(ctx, job.id, text.id);
    expect(docx).toMatchObject({ name: "Dokument Erbe.docx", inline: false });
    const xml = strFromU8(unzipSync(new Uint8Array(docx.bytes))["word/document.xml"]!);
    expect(xml).toContain("Freier Text");
    expect(xml).not.toContain("Tübingen");
    const other = await setup();
    await expect(documentPdf(other.ctx, job.id, doc.id)).rejects.toBeInstanceOf(NotFoundError);
    expect(disposition("Anschreiben Müller & Söhne.pdf", true)).toBe(
      `inline; filename="Anschreiben M_ller & S_hne.pdf"; filename*=UTF-8''Anschreiben%20M%C3%BCller%20%26%20S%C3%B6hne.pdf`,
    );
  });

  it("the PDF route answers the file, a 400 with the message, or a 404", async () => {
    const { user, job } = await setup();
    const doc = await letter(job.id, { text: "Hallo" });
    const text = await letter(job.id, { kind: "text" });
    const event = (docId: number | string, who: User = user) =>
      ({
        params: { id: String(job.id), doc: String(docId) },
        url: new URL(`http://app.test/jobs/${job.id}/documents/${docId}/pdf`),
        locals: { user: ctxFor(who).user, session: null },
      }) as never;
    const ok = await pdfRoute(event(doc.id));
    expect(ok.headers.get("content-type")).toBe("application/pdf");
    expect(ok.headers.get("content-disposition")).toContain("inline;");
    const refused = await pdfRoute(event(text.id));
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ errors: { __all__: [PDF_ONLY_LETTERS] } });
    await expect(pdfRoute(event("abc"))).rejects.toMatchObject({ status: 404 });
  });
});

describe("tailored CV", () => {
  async function withProfile() {
    const setupData = await setup();
    const [profile] = await db.select().from(t.profiles).where(eq(t.profiles.userId, setupData.user.id));
    const [experience] = await db
      .insert(t.experiences)
      .values({
        profileId: profile!.id,
        title: "Werkstudent",
        company: "Bosch",
        start: "2023-04-01",
        description: "Lange Beschreibung der Arbeit mit vielen Details.",
      })
      .returning();
    return { ...setupData, experience: experience! };
  }

  it("tailors with what the profile has, toggles changes, keeps settings", async () => {
    const { job, ctx, experience } = await withProfile();
    fake.answer({
      headline: "Data Engineer",
      summary: "Kurz.",
      experience: [
        { id: experience.id, description: "Kurz gefasst." },
        { id: 999, description: "erfunden" },
      ],
      education: [],
      skills: ["sql", "Kochen"],
      reasons: [{ part: "summary", id: 0, why: "passt" }],
    });
    expect(await tailorJobCv(ctx, job.id)).toEqual({ notice: TAILORED });
    let data = await jobDocuments(ctx, job.id);
    expect(data.cv.tailored).toBe(true);
    expect(data.cv.cv.experience[0]!.description).toBe("Kurz gefasst.");
    expect(data.cv.cv.skills).toEqual(["SQL"]);
    expect(data.cv.changes.map((change) => change.key)).toContain(`experience:${experience.id}`);
    await toggleCvChange(ctx, job.id, { key: `experience:${experience.id}` });
    data = await jobDocuments(ctx, job.id);
    expect(data.cv.cv.experience[0]!.description).toBe("Lange Beschreibung der Arbeit mit vielen Details.");
    expect(await errorsOf(toggleCvChange(ctx, job.id, { key: "nope" }))).toEqual({
      key: ["Diese Änderung gibt es nicht mehr."],
    });
    await saveCvSettings(ctx, job.id, { layout: "modern", length: "2", language: "en", use_upload: "true" });
    data = await jobDocuments(ctx, job.id);
    expect(data.cv).toMatchObject({ layout: "modern", length: 2, language: "en", useUpload: false });
    const pdf = await cvPdf(ctx, job.id);
    expect(pdf).toMatchObject({ name: "Lebenslauf Erbe.pdf", inline: true });
  });

  it("an empty profile or a failing AI leaves the CV as it was", async () => {
    const { user, job, ctx } = await setup();
    await db.update(t.profiles).set({ skills: [] }).where(eq(t.profiles.userId, user.id));
    expect(await errorsOf(tailorJobCv(ctx, job.id))).toEqual({ __all__: [PROFILE_EMPTY] });
    expect(fake.calls).toEqual([]);
    const other = await withProfile();
    fake.fail(new Error("down"));
    expect(await errorsOf(tailorJobCv(other.ctx, other.job.id))).toEqual({ __all__: [TAILOR_FAILED] });
    expect((await jobDocuments(other.ctx, other.job.id)).cv.tailored).toBe(false);
  });

  it("downloads the uploaded CV when chosen", async () => {
    const { user, job, ctx } = await setup();
    const root = mkdtempSync(join(tmpdir(), "uploads-"));
    mkdirSync(join(root, "cvs"));
    writeFileSync(join(root, "cvs", "lebenslauf.pdf"), "%PDF-1.4 hochgeladen");
    const previous = process.env.UPLOADS_DIR;
    process.env.UPLOADS_DIR = root;
    try {
      await db.update(t.profiles).set({ cvPath: "cvs/lebenslauf.pdf" }).where(eq(t.profiles.userId, user.id));
      await saveCvSettings(ctx, job.id, { use_upload: "true" });
      expect(await cvPdf(ctx, job.id)).toMatchObject({
        name: "lebenslauf.pdf",
        inline: false,
        type: "application/pdf",
      });
    } finally {
      if (previous === undefined) delete process.env.UPLOADS_DIR;
      else process.env.UPLOADS_DIR = previous;
    }
  });
});

describe("follow-up mail (Start)", () => {
  it("writes once, saves a free text, replays the saved one", async () => {
    const { job, ctx } = await setup();
    await db.update(t.jobs).set({ applicationDate: "2026-11-20" }).where(eq(t.jobs.id, job.id));
    await db
      .insert(t.contacts)
      .values({ jobId: job.id, salutation: "Frau", name: "Eva Schmidt", email: "eva@erbe.de" });
    fake.answer({ text: " Guten Tag Frau Schmidt, … " });
    const draft = await draftFollowUp(ctx, job.id);
    expect(draft).toMatchObject({
      text: "Guten Tag Frau Schmidt, …",
      subject: "Nachfrage zu meiner Bewerbung als Data Engineer",
      to: "eva@erbe.de",
    });
    expect(draft.url).toMatch(new RegExp(`^/jobs/${job.id}\\?doc=\\d+#kommunikation$`));
    expect(fake.calls[0]!.prompt).toContain("20.11.2026");
    expect(fake.calls[0]!.prompt).toContain("Max Müßig");
    expect(await draftFollowUp(ctx, job.id)).toMatchObject({ replayed: true, text: draft.text });
    expect(fake.calls).toHaveLength(1);
    const [row] = await db
      .select()
      .from(t.coverLetters)
      .where(and(eq(t.coverLetters.jobId, job.id), eq(t.coverLetters.kind, "text")));
    expect(row!.title).toBe("Nachfrage");
  });

  it("an empty answer or a failure is said, nothing saved", async () => {
    const { job, ctx } = await setup();
    fake.answer({ text: "  " });
    expect(await errorsOf(draftFollowUp(ctx, job.id))).toEqual({
      __all__: ["Die KI hat keinen Text geliefert. Bitte versuche es erneut."],
    });
    fake.fail(new Error("down"));
    expect(await errorsOf(draftFollowUp(ctx, job.id))).toEqual({
      __all__: ["Die Nachfrage konnte nicht entworfen werden. Bitte versuche es erneut."],
    });
    expect(await db.select().from(t.coverLetters).where(eq(t.coverLetters.jobId, job.id))).toEqual([]);
  });
});

describe("the actions route", () => {
  function post(user: User, jobId: number, op: string, fields: Record<string, string>, enhanced = true) {
    const url = new URL(`http://app.test/jobs/${jobId}/documents?/${op}`);
    const jar = new Map<string, string>();
    return {
      jar,
      event: {
        request: new Request(url, {
          method: "POST",
          body: new URLSearchParams(fields),
          headers: enhanced ? { "x-sveltekit-action": "true", accept: "application/json" } : {},
        }),
        url,
        params: { id: String(jobId) },
        cookies: {
          get: (name: string) => jar.get(name),
          set: (name: string, value: string) => void jar.set(name, value),
          getAll: () => [],
          delete: (name: string) => void jar.delete(name),
          serialize: () => "",
        } as unknown as Cookies,
        locals: { user: ctxFor(user).user, session: null },
        setHeaders: () => {},
      } as never,
    };
  }

  it("answers enhanced posts with the result and plain posts with a redirect and a toast", async () => {
    const { user, job } = await setup();
    const created = await actions.create(
      post(user, job.id, "create", { request_id: randomUUID(), kind: "letter" }).event,
    );
    expect(created).toMatchObject({ op: "create", notice: "Dokument erstellt" });
    const failed = await actions.create(post(user, job.id, "create", { kind: "letter" }).event);
    expect(failed).toMatchObject({ status: 400, data: { errors: { request_id: [expect.any(String)] } } });
    const plain = post(user, job.id, "delete", { id: String((created as { selected: number }).selected) }, false);
    await expect(actions.delete(plain.event)).rejects.toMatchObject({
      status: 303,
      location: `/jobs/${job.id}#kommunikation`,
    });
    expect(plain.jar.get("flash")).toContain("Dokument gelöscht");
  });
});
