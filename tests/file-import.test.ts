// "Mehrere aus Datei" on Stelle hinzufügen: the page's file action and the import behind it. The
// vectors are in tests/fixtures/file-import.json. The AI is the fake model.
import { readFileSync } from "node:fs";
import type { Cookies } from "@sveltejs/kit";
import { asc, eq, isNull } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { encryptSecret } from "../src/lib/server/ai/crypto.ts";
import { removeFakeModel, useFakeModel, type FakeModel } from "../src/lib/server/ai/fake.ts";
import { jobsPrompt, type ListedJob } from "../src/lib/server/ai/tasks/extract-jobs.ts";
import { jobFileProblem, JOB_FILE_ACCEPT, JOB_FILE_HELP } from "../src/lib/schemas/intake.ts";
import * as t from "../src/lib/server/db/schema/index.ts";
import {
  fileText,
  groundedItem,
  importNotice,
  linkList,
  MAX_FILE_JOBS,
} from "../src/lib/server/features/jobs/file-import.ts";
import { fetchTask, parseTask } from "../src/lib/server/features/jobs/tasks.ts";
import { UnreadableDocument } from "../src/lib/server/features/documents/extract.ts";
import { drain, stopBoss } from "../src/lib/server/queue/boss.ts";
import { actions } from "../src/routes/(app)/jobs/new/+page.server.ts";
import { makePdf } from "./documents.ts";
import { createJob, createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

type User = Awaited<ReturnType<typeof createUser>>;

const vectors = JSON.parse(readFileSync(new URL("./fixtures/file-import.json", import.meta.url), "utf8")) as {
  prompt: { text: string; name: string; limit: number; rendered: string };
  links: { text: string; ai: boolean; items: { url: string }[] | null }[];
  grounded: { text: string; cases: { item: Record<string, string | null>; args: Record<string, string> }[] };
  file_text: { name: string; data: number[]; text?: string; error?: string }[];
};

let fake: FakeModel;
const savedTokens = process.env.SHARED_LLM_FREE_TOKENS;

async function sharedModel() {
  const values = { provider: "mistral", model: "shared", apiKey: encryptSecret("k") };
  const updated = await db.update(t.llmSettings).set(values).where(isNull(t.llmSettings.userId)).returning();
  if (!updated.length) await db.insert(t.llmSettings).values(values);
}

beforeEach(async () => {
  process.env.SHARED_LLM_FREE_TOKENS = "100000";
  fake = useFakeModel();
  await sharedModel();
});
afterEach(async () => {
  removeFakeModel();
  delete process.env.LIMIT_JOBS_PER_USER;
  if (savedTokens === undefined) delete process.env.SHARED_LLM_FREE_TOKENS;
  else process.env.SHARED_LLM_FREE_TOKENS = savedTokens;
  // The link jobs' fetches go nowhere; they must not run in the next test.
  await drain(fetchTask, parseTask);
});
afterAll(() => stopBoss({ graceful: false }));

function fakeCookies() {
  const jar = new Map<string, string>();
  return {
    jar,
    cookies: {
      get: (name: string) => jar.get(name),
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      set: (name: string, value: string) => void jar.set(name, value),
      delete: (name: string) => void jar.delete(name),
      serialize: () => "",
    } as unknown as Cookies,
  };
}

/** Posts `file` (or nothing) to the page's file action; answers the redirect, the data or the failure. */
async function upload(user: User, file: File | null) {
  const url = new URL("http://app.test/jobs/new?/file&step=file");
  const body = new FormData();
  if (file) body.set("file", file);
  const { jar, cookies } = fakeCookies();
  const event = {
    request: new Request(url, { method: "POST", body }),
    url,
    cookies,
    locals: { user: ctxFor(user).user, session: null },
  } as never;
  const flash = () => (JSON.parse(jar.get("flash") ?? "[]") as { text: string }[]).map((f) => f.text);
  try {
    const result = (await actions.file(event)) as
      | { imported: object }
      | { status: number; data: { errors: Record<string, string[]> } };
    return { result, flash: flash() };
  } catch (thrown) {
    const redirect = thrown as { status: number; location: string };
    if (typeof redirect.location !== "string") throw thrown;
    return { redirect, flash: flash() };
  }
}

const file = (content: string | Uint8Array, name: string) => new File([content as BlobPart], name);
const errorsOf = (answer: Awaited<ReturnType<typeof upload>>) =>
  (answer.result as { data: { errors: Record<string, string[]> } }).data.errors;

async function jobsOf(user: User) {
  return db.select().from(t.jobs).where(eq(t.jobs.ownerId, user.id)).orderBy(asc(t.jobs.id));
}

const listed = (fields: Partial<ListedJob>): ListedJob => ({
  url: "",
  title: "",
  company: "",
  location: "",
  status: "",
  notes: "",
  text: "",
  ...fields,
});

describe("the old code's vectors", () => {
  it("renders the prompt verbatim", () => {
    const { text, name, limit, rendered } = vectors.prompt;
    expect(limit).toBe(MAX_FILE_JOBS);
    expect(jobsPrompt(text, name, limit)).toBe(rendered);
  });

  it("tells a plain link list from anything else", () => {
    for (const { text, ai, items } of vectors.links) expect([text, linkList(text)]).toEqual([text, ai ? null : items]);
  });

  it("keeps only what the AI points at in the file", () => {
    const { text, cases } = vectors.grounded;
    for (const { item, args } of cases) expect(groundedItem(item, text)).toEqual(args);
  });

  it("reads text files as UTF-8 (BOM dropped) or Windows-1252, and refuses other kinds", async () => {
    for (const { name, data, text, error } of vectors.file_text) {
      const read = fileText(name, new Uint8Array(data));
      if (error !== undefined) await expect(read).rejects.toEqual(new UnreadableDocument(error));
      else expect(await read).toBe(text);
    }
  });

  it("checks the upload as the old form did", () => {
    expect(JOB_FILE_ACCEPT).toBe(".csv,.docx,.json,.md,.odt,.pdf,.txt");
    expect(JOB_FILE_HELP).toBe(
      "Linkliste, Tabelle (CSV), JSON-Export, Notizen oder Anzeigen als PDF/Word. Höchstens 10 MB.",
    );
    expect(jobFileProblem(null)).toBe("Dieses Feld ist zwingend erforderlich.");
    expect(jobFileProblem({ name: "a.txt", size: 0 })).toBe("Die übertragene Datei ist leer.");
    expect(jobFileProblem({ name: "liste.XLSX", size: 3 })).toBe(
      "Dateiendung „xlsx“ ist nicht erlaubt. Erlaubte Dateiendungen sind: „csv, docx, json, md, odt, pdf, txt“.",
    );
    expect(jobFileProblem({ name: ".txt", size: 3 })).toMatch(/^Dateiendung „“ ist nicht erlaubt/);
    expect(jobFileProblem({ name: "a.TXT", size: 10 * 1024 * 1024 })).toBeNull();
    expect(jobFileProblem({ name: "a.txt", size: 10 * 1024 * 1024 + 1 })).toBe("Die Datei ist größer als 10 MB.");
  });

  it("words the import's notice", () => {
    const notice = (created: number, existing: number, skipped: number) =>
      importNotice({ created, existing, skipped, ai: false });
    expect(notice(0, 0, 3)).toBeNull();
    expect(notice(2, 0, 0)).toBe("Import: 2 neu. Die Anzeigen werden im Hintergrund geladen.");
    expect(notice(0, 1, 2)).toBe(
      "Import: 0 neu, 1 schon gespeichert, 2 ohne Link oder Firma übersprungen. Die Anzeigen werden im Hintergrund geladen.",
    );
  });
});

describe("importing a file", () => {
  it("a link list needs no AI: one link job per distinct link, then Start with the counts", async () => {
    const user = await createUser();
    const answer = await upload(user, file("https://a.example/1\nhttps://a.example/1, https://b.example/2\n", "l.txt"));
    expect(answer.redirect).toEqual(expect.objectContaining({ status: 303, location: "/" }));
    expect(answer.flash).toEqual(["Import: 2 neu. Die Anzeigen werden im Hintergrund geladen."]);
    expect(fake.calls).toEqual([]);
    const jobs = await jobsOf(user);
    expect(jobs.map((job) => job.url)).toEqual(["https://a.example/1", "https://b.example/2"]);
    const imports = await db.select().from(t.jobImports).where(eq(t.jobImports.jobId, jobs[0]!.id));
    expect(imports).toMatchObject([{ state: "pending", source: "file" }]);

    // Again with one more: the known ones are found, not saved twice.
    const again = await upload(user, file("https://a.example/1 https://c.example/3", "l.md"));
    expect(again.flash).toEqual(["Import: 1 neu, 1 schon gespeichert. Die Anzeigen werden im Hintergrund geladen."]);
    expect(await jobsOf(user)).toHaveLength(3);
  });

  it("anything else is read by the AI; only what is in the file is kept, notes go on new jobs", async () => {
    const user = await createUser();
    const known = await createJob(user, { url: "https://jobs.example/9", canonicalUrl: "https://jobs.example/9" });
    const csv = [
      "Link;Stelle;Firma;Ort;Status;Notiz",
      "https://jobs.example/1;Data Scientist;ACME GmbH;Tübingen;Beworben;Gespräch am 3.12.",
      ";Werkstudent Backend;Erbe;Tübingen;Interessant;",
      "https://jobs.example/9;Bekannt;Alt;;;",
      ";Ohne Firma;;;;",
    ].join("\n");
    fake.answer({
      jobs: [
        listed({
          url: "https://jobs.example/1",
          title: "Data Scientist",
          company: "ACME GmbH",
          location: "Tübingen",
          status: "APPLIED",
          notes: "Gespräch am 3.12.",
        }),
        listed({ title: "Werkstudent Backend", company: "Erbe", location: "Tübingen", status: "NEW" }),
        listed({ url: "https://jobs.example/9", title: "Bekannt", company: "Alt", notes: "nicht für Bekannte" }),
        // Invented: a link and a company that are not in the file; nothing left to save it by.
        listed({ url: "https://erfunden.example/1", title: "Ohne Firma", company: "Erfunden AG" }),
      ],
    });
    const answer = await upload(user, file(csv, "export.csv"));
    expect(answer.flash).toEqual([
      "Import: 2 neu, 1 schon gespeichert, 1 ohne Link oder Firma übersprungen. Die Anzeigen werden im Hintergrund geladen.",
    ]);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).toMatchObject({ name: "JobList", prompt: jobsPrompt(csv, "export.csv", 50) });
    const [usage] = await db.select().from(t.aiUsage).where(eq(t.aiUsage.userId, user.id));
    expect(usage).toMatchObject({ action: "extract_jobs" });

    const jobs = await jobsOf(user);
    expect(jobs.map((job) => [job.url, job.title, job.company, job.location, job.status])).toEqual([
      ["https://jobs.example/9", "Stelle", "", "", "NEW"],
      // As before: a link runs up to the next space or quote, so "https://jobs.example/1;Data" hides "Data" from the
      // prose and the title is dropped (the fetched listing fills it in).
      ["https://jobs.example/1", "", "ACME GmbH", "Tübingen", "APPLIED"],
      ["", "Werkstudent Backend", "Erbe", "Tübingen", "NEW"],
    ]);
    const saved = await db.select().from(t.notes).where(eq(t.notes.ownerId, user.id));
    expect(saved.map((note) => [note.jobId, note.text, note.kind])).toEqual([
      [jobs[1]!.id, "Gespräch am 3.12.", "note"],
    ]);
    expect(known.id).toBe(jobs[0]!.id);
  });

  it("ad text from the file is captured; at most 50 jobs; the job limit skips the rest", async () => {
    const user = await createUser();
    const ad = "Wir suchen eine Werkstudentin für Data Science in Tübingen. Du baust Modelle mit Python.";
    fake.answer({ jobs: [listed({ text: ad, title: "Werkstudentin", company: "" })] });
    await upload(user, file(`Notizen\n${ad}`, "notizen.txt"));
    const [job] = await jobsOf(user);
    const [snapshot] = await db.select().from(t.jobSnapshots).where(eq(t.jobSnapshots.jobId, job!.id));
    expect(snapshot).toMatchObject({ source: "file", rawText: ad });

    const many = Array.from({ length: 60 }, (_, i) => `https://many.example/${i}`).join("\n");
    process.env.LIMIT_JOBS_PER_USER = "40";
    const answer = await upload(user, file(many, "many.txt"));
    expect(answer.flash).toEqual([
      "Import: 39 neu, 11 ohne Link oder Firma übersprungen. Die Anzeigen werden im Hintergrund geladen.",
    ]);
    expect(await jobsOf(user)).toHaveLength(40);
  });

  it("reads ads saved as PDF", async () => {
    const user = await createUser();
    const pdf = makePdf("Data Scientist bei ACME GmbH in Tuebingen: https://jobs.example/pdf-1 Bewerbung bis Ende Mai");
    fake.answer({
      jobs: [listed({ url: "https://jobs.example/pdf-1", title: "Data Scientist", company: "ACME GmbH" })],
    });
    const answer = await upload(user, file(pdf, "anzeige.pdf"));
    expect(answer.flash).toEqual(["Import: 1 neu. Die Anzeigen werden im Hintergrund geladen."]);
    expect(fake.calls[0]!.prompt).toContain("File name: anzeige.pdf");
    expect(fake.calls[0]!.prompt).toContain("Data Scientist bei ACME GmbH in Tuebingen");
    expect((await jobsOf(user)).map((job) => [job.url, job.company])).toEqual([
      ["https://jobs.example/pdf-1", "ACME GmbH"],
    ]);
  }, 20_000);

  it("a file without jobs stays on the tab", async () => {
    const user = await createUser();
    fake.answer({ jobs: [] });
    const answer = await upload(user, file("Nur eine Einkaufsliste: Milch, Brot", "liste.txt"));
    expect(answer.result).toEqual({ imported: { created: 0, existing: 0, skipped: 0, ai: true } });
    expect(answer.flash).toEqual([]);
  });

  it("refuses with the old messages on the file field", async () => {
    const user = await createUser();
    expect(errorsOf(await upload(user, null))).toEqual({ file: ["Dieses Feld ist zwingend erforderlich."] });
    expect(errorsOf(await upload(user, file("", "a.txt")))).toEqual({ file: ["Die übertragene Datei ist leer."] });
    expect(errorsOf(await upload(user, file("x", "a.xlsx"))).file![0]).toMatch(/^Dateiendung „xlsx“/);
    expect(errorsOf(await upload(user, file(new Uint8Array(10 * 1024 * 1024 + 1), "a.txt")))).toEqual({
      file: ["Die Datei ist größer als 10 MB."],
    });
    expect(errorsOf(await upload(user, file(" \n\t", "a.csv")))).toEqual({ file: ["Die Datei ist leer."] });
    expect(errorsOf(await upload(user, file("kein PDF", "a.pdf")))).toEqual({
      file: ["Die Datei ließ sich nicht öffnen. Ist sie beschädigt oder passwortgeschützt?"],
    });
    fake.fail(new Error("provider down"));
    expect(errorsOf(await upload(user, file("Data Scientist bei ACME", "a.txt")))).toEqual({
      file: ["Die KI konnte die Datei nicht auswerten: provider down"],
    });
    await db.delete(t.llmSettings);
    expect(errorsOf(await upload(user, file("Data Scientist bei ACME", "a.txt")))).toEqual({
      file: ["Für KI-Funktionen trag unter Einstellungen deinen eigenen API-Key ein."],
    });
    // A link list still works without AI.
    expect((await upload(user, file("https://a.example/1", "a.txt"))).flash).toHaveLength(1);
    expect(await jobsOf(user)).toHaveLength(1);
  });
});
