// The CV:
// storing, replacing, deleting and downloading the file, and reading it with AI as a task, for the
// onboarding draft and for the profile page's import.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, isNull } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { encryptSecret } from "../src/lib/server/ai/crypto.ts";
import { removeFakeModel, useFakeModel, type FakeModel } from "../src/lib/server/ai/fake.ts";
import * as schema from "../src/lib/server/db/schema/index.ts";
import { NotFoundError, ValidationError } from "../src/lib/server/errors.ts";
import {
  contentDisposition,
  cvDownload,
  cvInfo,
  deleteCv,
  readState,
  storedName,
  uploadCv,
} from "../src/lib/server/features/profile/cv.ts";
import { boundedCv, month } from "../src/lib/server/features/profile/cv-rules.ts";
import { cvReadTask, CV_PROMPT, readCv, requestCvRead } from "../src/lib/server/features/profile/cv-read.ts";
import { drain, stopBoss } from "../src/lib/server/queue/boss.ts";
import { GET as download } from "../src/routes/(app)/profile/cv/+server.ts";
import { createUser, ctxFor, db, useCleanDatabase } from "./db.ts";
import { LONG, makePdf } from "./documents.ts";

useCleanDatabase();

type User = Awaited<ReturnType<typeof createUser>>;

let uploads: string;
let fake: FakeModel;
beforeEach(async () => {
  // Reads a test asked for and didn't run: the database is empty now, so they end without doing anything.
  await drain(cvReadTask);
  uploads = mkdtempSync(join(tmpdir(), "uploads-"));
  process.env.UPLOADS_DIR = uploads;
  fake = useFakeModel();
});
afterEach(() => {
  removeFakeModel();
  delete process.env.UPLOADS_DIR;
  rmSync(uploads, { recursive: true, force: true });
});
afterAll(() => stopBoss({ graceful: false }));

const pdf = (name = "cv.pdf", text = LONG) => new File([makePdf(text)], name, { type: "application/pdf" });

async function profileOf(user: User) {
  const [row] = await db.select().from(schema.profiles).where(eq(schema.profiles.userId, user.id));
  return row!;
}

async function sharedModel() {
  // The AI layer creates an empty shared row on first use.
  await db.delete(schema.llmSettings).where(isNull(schema.llmSettings.userId));
  await db.insert(schema.llmSettings).values({ provider: "mistral", model: "shared", apiKey: encryptSecret("k") });
}

async function fields(fn: () => Promise<unknown>): Promise<Record<string, string[]>> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof ValidationError) return error.fields;
    throw error;
  }
  throw new Error("expected a ValidationError");
}

// The old test's extraction (test_cv_import.CV_OUT).
const CV_OUT = {
  first_name: "Ada",
  last_name: "Lovelace",
  email: "not-an-email",
  phone: "+49 1",
  website: "",
  street: "",
  postal_code: "72070",
  city: "Tübingen",
  country: "",
  experience: [
    {
      title: "Werkstudentin Data Science",
      company: "Bosch",
      location: "Stuttgart",
      start: "2023-04",
      end: "",
      description: "Dashboards",
    },
    { title: "Praktikum", company: "SAP", location: "", start: "2022", end: "2021", description: "" },
    { title: "Nebenjob", company: "Café", location: "", start: "unklar", end: "", description: "" },
  ],
  education: [
    {
      institution: "Universität Tübingen",
      degree: "B.Sc. Informatik",
      location: "Tübingen",
      start: "2019-10",
      end: "",
      description: "Schwerpunkt ML",
    },
    {
      institution: "Gymnasium Rottenburg",
      degree: "Abitur",
      location: "",
      start: "",
      end: "2019",
      description: "Note 1,7",
    },
    { institution: "", degree: "Kurs", location: "", start: "2020", end: "", description: "" },
    { institution: "Volkshochschule", degree: "Kurs", location: "", start: "", end: "", description: "" },
  ],
  skills: ["Python", "python", "Englisch C1"],
};

describe("storing the file", () => {
  it("checks extension, size and presence with the old messages", async () => {
    const ctx = ctxFor(await createUser());
    expect(await fields(() => uploadCv(ctx, null))).toEqual({ cv: ["Dieses Feld ist zwingend erforderlich."] });
    expect(await fields(() => uploadCv(ctx, new File(["x"], "cv.exe")))).toEqual({
      cv: ["Dateiendung „exe“ ist nicht erlaubt. Erlaubte Dateiendungen sind: „pdf, doc, docx, odt“."],
    });
    expect(await fields(() => uploadCv(ctx, new File([], "cv.pdf")))).toEqual({
      cv: ["Die übertragene Datei ist leer."],
    });
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "cv.pdf");
    expect(await fields(() => uploadCv(ctx, big))).toEqual({ cv: ["Die Datei ist größer als 10 MB."] });
  });

  it("stores under cv/<user id>/, replaces and deletes the old file, and clears the draft", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    const first = await uploadCv(ctx, pdf("Mein Lebenslauf (2026).pdf"));
    expect(first.path).toBe(`cv/${user.id}/Mein_Lebenslauf_2026.pdf`);
    expect(readFileSync(join(uploads, first.path))).toEqual(Buffer.from(makePdf(LONG)));
    await db
      .update(schema.profiles)
      .set({ onboardingCvData: { first_name: "Ada", _revision: "r1", _source_file: first.path } })
      .where(eq(schema.profiles.userId, user.id));

    const second = await uploadCv(ctx, pdf("Mein Lebenslauf (2026).pdf"));
    expect(second.path).toMatch(new RegExp(`^cv/${user.id}/Mein_Lebenslauf_2026_[A-Za-z0-9]{7}\\.pdf$`));
    expect(existsSync(join(uploads, first.path))).toBe(false);
    expect(existsSync(join(uploads, second.path))).toBe(true);
    const profile = await profileOf(user);
    expect(profile.cvPath).toBe(second.path);
    expect(profile.onboardingCvData).toEqual({});
    // A profile created by the upload counts as onboarded, like the old lazily created one.
    expect(profile.onboardingStep).toBe(5);

    await deleteCv(ctx);
    expect((await profileOf(user)).cvPath).toBe("");
    expect(existsSync(join(uploads, second.path))).toBe(false);
    await deleteCv(ctx);
  });

  it("keeps file names safe and short", () => {
    expect(storedName("../../etc/passwd", 7)).toBe("passwd");
    expect(storedName("Lebenslauf Müller.pdf", 7)).toBe("Lebenslauf_Müller.pdf");
    expect(storedName("<>?.pdf", 7)).toBe(".pdf");
    expect(storedName("..", 7)).toBe("lebenslauf");
    const long = storedName(`${"a".repeat(200)}.docx`, 12345);
    expect(`cv/12345/${long}`.length).toBe(100);
    expect(long.endsWith(".docx")).toBe(true);
  });
});

describe("downloading", () => {
  it("serves the owner's file with its name; 404 without one, for anybody else's", async () => {
    const user = await createUser();
    const other = await createUser();
    await expect(cvDownload(ctxFor(user))).rejects.toBeInstanceOf(NotFoundError);
    await uploadCv(ctxFor(user), pdf("cv.pdf"));
    const cv = await cvDownload(ctxFor(user));
    expect(cv).toMatchObject({ name: "cv.pdf", type: "application/pdf" });
    await expect(cvDownload(ctxFor(other))).rejects.toBeInstanceOf(NotFoundError);

    const event = (who: User | null) =>
      ({ locals: { user: who ? ctxFor(who).user : null }, url: new URL("http://app.test/profile/cv") }) as never;
    const response = await download(event(user));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toBe('inline; filename="cv.pdf"');
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(makePdf(LONG));
    await expect(download(event(other))).rejects.toMatchObject({ status: 404 });
    await expect(download(event(null))).rejects.toMatchObject({ status: 303, location: "/login?next=%2Fprofile%2Fcv" });
    expect(contentDisposition("Lebenslauf_Müller.pdf")).toBe("inline; filename*=utf-8''Lebenslauf_M%C3%BCller.pdf");
  });
});

describe("reading for the onboarding draft", () => {
  it("stores a bounded draft from this file without applying anything, and tells the page", async () => {
    await sharedModel();
    const user = await createUser({ firstName: "" });
    const ctx = ctxFor(user);
    const { path } = await uploadCv(ctx, pdf());
    await requestCvRead(ctx, "draft");
    let info = await cvInfo(await profileOf(user));
    expect(info.read).toMatchObject({ state: "pending", mode: "draft", file: path });
    expect(info.ready).toBe(false);

    fake.answer({ ...CV_OUT, skills: [...CV_OUT.skills, "x".repeat(81)] });
    expect(await drain(cvReadTask)).toBe(1);
    expect(fake.calls[0]?.name).toBe("CVFields");
    expect(fake.calls[0]?.prompt).toBe(CV_PROMPT.replace("{text}", LONG));
    const profile = await profileOf(user);
    expect(profile.skills).toEqual([]);
    expect(profile.onboardingCvData).toMatchObject({
      first_name: "Ada",
      skills: ["Python", "Englisch C1", "x".repeat(80)],
      _source_file: path,
      _read: {
        state: "done",
        mode: "draft",
        message: "Lebenslauf eingelesen. Die erkannten Angaben kannst du vor dem Speichern prüfen.",
      },
    });
    expect(profile.onboardingCvData._revision).toMatch(/^[0-9a-f]{32}$/);
    const [usage] = await db.select().from(schema.aiUsage);
    expect(usage).toMatchObject({ action: "extract_cv", task: "CVFields" });
    info = await cvInfo(profile);
    expect(info).toMatchObject({
      name: "cv.pdf",
      url: "/profile/cv",
      ready: true,
      help: "PDF, Word oder ODT, höchstens 10 MB.",
    });
    expect(info.updated).toBeInstanceOf(Date);
  });

  it("stores the reason when the CV can't be read, without the provider's details", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    await uploadCv(ctx, pdf());
    await readCv(user.id, "draft");
    expect((await profileOf(user)).onboardingCvData._read?.message).toBe(
      "Lebenslauf gespeichert. Für KI-Funktionen trag unter Einstellungen deinen eigenen API-Key ein. " +
        "Du kannst ohne Einlesen fortfahren.",
    );
    await sharedModel();
    await uploadCv(ctx, pdf("scan.pdf", "Hi"));
    await readCv(user.id, "draft");
    expect((await profileOf(user)).onboardingCvData._read?.message).toContain("eingescannt");
    await uploadCv(ctx, pdf("old.doc"));
    await readCv(user.id, "draft");
    expect((await profileOf(user)).onboardingCvData._read?.message).toContain("Alte .doc-Dateien");
    await uploadCv(ctx, pdf("retry.pdf"));
    fake.fail(new Error("private provider secret"));
    await readCv(user.id, "draft");
    const profile = await profileOf(user);
    expect(profile.onboardingCvData._read).toMatchObject({
      state: "failed",
      message: "Lebenslauf gespeichert. Das Einlesen hat gerade nicht geklappt. Du kannst trotzdem fortfahren.",
    });
    expect(profile.cvPath).toMatch(/retry\.pdf$/);
    expect(profile.onboardingCvData._revision).toBeUndefined();
  });

  it("reads the file stored when it runs; a read nobody finished counts as failed", async () => {
    await sharedModel();
    const user = await createUser();
    const ctx = ctxFor(user);
    await uploadCv(ctx, pdf("old.pdf"));
    await requestCvRead(ctx, "draft");
    fake.respond(() => CV_OUT);
    // A new upload while the read waits: the queued read covers the new file; the old pending state is gone.
    await uploadCv(ctx, pdf("new.pdf"));
    expect((await profileOf(user)).onboardingCvData).toEqual({});
    await readCv(user.id, "draft");
    expect((await profileOf(user)).onboardingCvData._source_file).toMatch(/new\.pdf$/);

    const read = {
      state: "pending",
      mode: "draft",
      file: "cv/1/a.pdf",
      message: "",
      at: "2026-12-10T10:00:00Z",
    } as const;
    expect(readState({ _read: read }, "cv/1/a.pdf", new Date("2026-12-10T10:10:00Z"))?.state).toBe("pending");
    expect(readState({ _read: read }, "cv/1/a.pdf", new Date("2026-12-10T10:16:00Z"))).toMatchObject({
      state: "failed",
    });
    expect(readState({ _read: read }, "cv/1/b.pdf")).toBeNull();
  });

  it("needs a stored CV", async () => {
    const ctx = ctxFor(await createUser());
    expect(await fields(() => requestCvRead(ctx, "draft"))).toEqual({ cv: ["Lade zuerst einen Lebenslauf hoch."] });
    expect(await fields(() => requestCvRead(ctx, "import"))).toEqual({
      __all__: ["Lade zuerst einen Lebenslauf hoch."],
    });
  });
});

describe("importing into the profile", () => {
  it("fills only blanks, skips invalid values and duplicates, and counts what it added", async () => {
    await sharedModel();
    const user = await createUser({ firstName: "Grace" });
    const ctx = ctxFor(user);
    await uploadCv(ctx, pdf());
    await db.update(schema.profiles).set({ city: "Rottenburg" }).where(eq(schema.profiles.userId, user.id));
    fake.respond(() => CV_OUT);
    await requestCvRead(ctx, "import");
    await drain(cvReadTask);
    let profile = await profileOf(user);
    expect(profile.onboardingCvData._read).toMatchObject({
      state: "done",
      mode: "import",
      message: "Übernommen: 2 Einträge, 2 Ausbildungen, 2 Skills, 3 Angaben.",
    });
    await readCv(user.id, "import"); // a second run adds nothing new
    profile = await profileOf(user);
    expect(profile.onboardingCvData._read?.message).toBe(
      "Übernommen: 0 Einträge, 0 Ausbildungen, 0 Skills, 0 Angaben.",
    );
    expect(fake.calls[0]?.prompt).toContain(LONG);

    const [names] = await db.select().from(schema.users).where(eq(schema.users.id, user.id));
    expect([names?.firstName, names?.lastName]).toEqual(["Grace", "Lovelace"]);
    expect([profile.city, profile.postalCode, profile.phone, profile.email]).toEqual([
      "Rottenburg",
      "72070",
      "+49 1",
      "",
    ]);
    expect(profile.skills).toEqual(["Python", "Englisch C1"]);
    const jobs = await db.select().from(schema.experiences).where(eq(schema.experiences.profileId, profile.id));
    expect(jobs.map((e) => [e.title, e.start, e.end]).sort()).toEqual([
      ["Praktikum", "2022-01-01", null],
      ["Werkstudentin Data Science", "2023-04-01", null],
    ]);
    const schools = await db.select().from(schema.educations).where(eq(schema.educations.profileId, profile.id));
    expect(schools.map((e) => [e.degree, e.start, e.end]).sort()).toEqual([
      ["Abitur", null, "2019-01-01"],
      ["B.Sc. Informatik", "2019-10-01", null],
    ]);
  });

  it("names a failure without the provider's details and changes nothing", async () => {
    await sharedModel();
    const user = await createUser();
    await uploadCv(ctxFor(user), pdf());
    fake.fail(new Error("quota exceeded"));
    await readCv(user.id, "import");
    const profile = await profileOf(user);
    expect(profile.onboardingCvData._read?.message).toBe(
      "Die KI-Anfrage ist fehlgeschlagen. Bitte versuche es erneut.",
    );
    expect(await db.select().from(schema.experiences)).toEqual([]);
  });
});

describe("draft rules", () => {
  it("reads months like the old _month and bounds the stored draft", () => {
    expect([month("2023-04"), month("2023"), month(" 2023-4 "), month("2023-13"), month("unklar"), month("")]).toEqual([
      "2023-04-01",
      "2023-01-01",
      "2023-04-01",
      null,
      null,
      null,
    ]);
    const bounded = boundedCv({
      first_name: "A".repeat(300),
      skills: ["Python", "python", 3, "Go"],
      experience: [{ title: "T", description: "d".repeat(3000), extra: "x" }, "junk", ...Array(60).fill({})],
    });
    expect(bounded.first_name).toHaveLength(200);
    expect(bounded.skills).toEqual(["Python", "Go"]);
    expect(bounded.experience).toHaveLength(49);
    expect(bounded.experience?.[0]).toEqual({
      title: "T",
      company: "",
      location: "",
      start: "",
      end: "",
      description: "d".repeat(2000),
    });
    expect(bounded.education).toEqual([]);
  });
});
