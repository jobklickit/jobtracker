// The onboarding:
// the question steps, resuming, the CV step, the review of the CV draft with its stale check, finishing, and the
// route with its redirects.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Cookies } from "@sveltejs/kit";
import { and, eq, isNull, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { encryptSecret } from "../src/lib/server/ai/crypto.ts";
import { removeFakeModel, useFakeModel, type FakeModel } from "../src/lib/server/ai/fake.ts";
import * as schema from "../src/lib/server/db/schema/index.ts";
import { ValidationError } from "../src/lib/server/errors.ts";
import {
  answerQuestion,
  cvStep,
  ENTRY_GONE,
  finishOnboarding,
  postponeQuestions,
  saveReview,
  STALE,
  type Fields,
} from "../src/lib/server/features/onboarding/commands.ts";
import { onboardingPage, type OnboardingData, type ReviewData } from "../src/lib/server/features/onboarding/page.ts";
import { draftFor, draftVersion, finishTarget, resumeStep } from "../src/lib/server/features/onboarding/rules.ts";
import { cvReadTask } from "../src/lib/server/features/profile/cv-read.ts";
import { drain, stopBoss } from "../src/lib/server/queue/boss.ts";
import { actions, load } from "../src/routes/(onboarding)/onboarding/[[stage]]/+page.server.ts";
import { createUser, ctxFor, db, useCleanDatabase } from "./db.ts";
import { LONG, makePdf } from "./documents.ts";

useCleanDatabase();

type User = Awaited<ReturnType<typeof createUser>>;

let uploads: string;
let fake: FakeModel;
beforeEach(async () => {
  await drain(cvReadTask);
  uploads = mkdtempSync(join(tmpdir(), "uploads-"));
  process.env.UPLOADS_DIR = uploads;
  // No answer programmed: any AI call fails the test unless a test programs one.
  fake = useFakeModel();
});
afterEach(() => {
  removeFakeModel();
  delete process.env.UPLOADS_DIR;
  rmSync(uploads, { recursive: true, force: true });
});
afterAll(() => stopBoss({ graceful: false }));

/** A new account as registration makes it: a profile at step 1. */
async function newcomer(overrides: Partial<typeof schema.users.$inferInsert> = {}) {
  const user = await createUser({ firstName: "", ...overrides });
  await db.insert(schema.profiles).values({ userId: user.id, onboardingStep: 1 });
  return user;
}

async function profileOf(user: User) {
  const [row] = await db.select().from(schema.profiles).where(eq(schema.profiles.userId, user.id));
  return row!;
}

async function setProfile(user: User, values: Partial<typeof schema.profiles.$inferInsert>) {
  await db.update(schema.profiles).set(values).where(eq(schema.profiles.userId, user.id));
}

async function userRow(user: User) {
  const [row] = await db.select().from(schema.users).where(eq(schema.users.id, user.id));
  return row!;
}

async function fieldsOf(fn: () => Promise<unknown>): Promise<Record<string, string[]>> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof ValidationError) return error.fields;
    throw error;
  }
  throw new Error("expected a ValidationError");
}

/** The page for a URL path ("/onboarding?step=2", "/onboarding/review"). */
async function page(user: User, path = "/onboarding"): Promise<OnboardingData | { redirect: string }> {
  const url = new URL(`http://app.test${path}`);
  const stage = (url.pathname.split("/")[2] ?? "question") as "question";
  const raw = url.searchParams.get("step");
  return onboardingPage(ctxFor(user), {
    stage,
    step: raw && ["1", "2", "3", "4"].includes(raw) ? (Number(raw) as 1) : null,
  });
}

async function data(user: User, path: string): Promise<OnboardingData> {
  const result = await page(user, path);
  if ("redirect" in result) throw new Error(`redirected to ${result.redirect}`);
  return result;
}

const question = (user: User, step: number, values: Fields = {}) =>
  answerQuestion(ctxFor(user), { step: String(step), ...values });

/** The review form exactly as the page shows it, as posted fields. */
function reviewFields(review: ReviewData, action = "continue"): Fields {
  const fields: Fields = { action, "preferences-version": review.version };
  for (const [prefix, values] of [
    ["name", review.name],
    ["contact", review.contact],
    ["preferences", review.preferences],
  ] as const)
    for (const [key, value] of Object.entries(values)) fields[`${prefix}-${key}`] = value;
  for (const kind of ["experience", "education"] as const) {
    fields[`${kind}-TOTAL_FORMS`] = String(review[kind].length);
    fields[`${kind}-INITIAL_FORMS`] = String(review[kind].length);
    review[kind].forEach((row, index) => {
      for (const [key, value] of Object.entries(row)) fields[`${kind}-${index}-${key}`] = value;
    });
  }
  return fields;
}

async function sharedModel() {
  await db.delete(schema.llmSettings).where(isNull(schema.llmSettings.userId));
  await db.insert(schema.llmSettings).values({ provider: "mistral", model: "shared", apiKey: encryptSecret("k") });
}

async function homeGeocodes(user: User): Promise<number> {
  const { rows } = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from pgboss.job where name = 'geo-geocode' and singleton_key = ${`geocode:home:${user.id}`}`,
  );
  return rows[0]?.n ?? 0;
}

describe("questions", () => {
  it("the four steps save, resume and complete", async () => {
    const user = await newcomer();
    expect(await question(user, 1, { first_name: "Ada" })).toEqual({
      redirect: "/onboarding/cv",
      notice: "Gespeichert",
    });
    expect(await page(user)).toEqual({ redirect: "/onboarding/cv" });
    expect(await cvStep(ctxFor(user), { action: "skip" }, null)).toEqual({ redirect: "/onboarding?step=2" });
    expect((await userRow(user)).firstName).toBe("Ada");
    await question(user, 2, { wanted_job_types: ["Praktikum", "Festanstellung"] });
    await question(user, 3, {
      wanted_fields: ["Informatik", "Forensik"],
      wanted_fields_extra: "Data Science, data science",
    });
    expect((await data(user, "/onboarding")).step).toBe(4);
    expect((await question(user, 4, { excluded_keywords: ["Consulting"] })).redirect).toBe("/onboarding/finish");
    expect(await page(user)).toEqual({ redirect: "/onboarding/finish" });
    expect(await finishOnboarding(ctxFor(user), { action: "finish" })).toEqual({
      redirect: "/",
      notice: "Dein Profil ist eingerichtet. Viel Erfolg bei deinen Bewerbungen!",
    });
    const profile = await profileOf(user);
    expect(profile.wantedJobTypes).toEqual(["Praktikum", "Festanstellung"]);
    expect(profile.wantedFields).toEqual(["Informatik", "Forensik", "Data Science"]);
    expect(profile.excludedKeywords).toEqual(["Consulting"]);
    expect(profile.skills).toEqual([]);
    expect(profile.onboardingStep).toBe(5);
  });

  it("validates, skips, and postpones with 'later'", async () => {
    const user = await newcomer();
    expect(await fieldsOf(() => question(user, 1, { first_name: "" }))).toEqual({
      first_name: ["Dieses Feld ist zwingend erforderlich."],
    });
    expect((await question(user, 1, { action: "skip" })).redirect).toBe("/onboarding/cv");
    expect((await cvStep(ctxFor(user), { action: "skip" }, null)).redirect).toBe("/onboarding?step=2");
    await question(user, 2, { wanted_job_types_extra: "Freelance" });
    expect((await data(user, "/onboarding?step=2")).groups?.[0]?.selected).toEqual(["Freelance"]);
    // Art der Stelle and Bereiche are one step: skipping it goes on to "Wo, und was auf keinen Fall?".
    expect((await question(user, 2, { action: "skip" })).redirect).toBe("/onboarding?step=4");
    expect((await question(user, 4, { action: "later" })).redirect).toBe("/onboarding/finish");
    const profile = await profileOf(user);
    expect(profile.wantedJobTypes).toEqual(["Freelance"]);
    expect(profile.onboardingStep).toBe(4);
    expect(await page(user)).toEqual({ redirect: "/onboarding/finish" });
    expect((await finishOnboarding(ctxFor(user), { action: "finish" })).redirect).toBe("/");
    expect(await page(user)).toEqual({ redirect: "/profile" });
  });

  it("saves own terms with the selection", async () => {
    const user = await newcomer();
    for (const [step, name, selected, custom, following] of [
      [2, "wanted_job_types", "Praktikum", "Freelance", "/onboarding?step=4"],
      [3, "wanted_fields", "Informatik", "Data Science", "/onboarding?step=4"],
      [4, "excluded_keywords", "Consulting", "Reisen", "/onboarding/finish"],
    ] as const) {
      await setProfile(user, { onboardingStep: step });
      expect((await question(user, step, { [name]: [selected], [`${name}_extra`]: custom })).redirect).toBe(following);
      const groups = (await data(user, `/onboarding?step=${step}`)).groups!;
      expect(groups.find((group) => group.field === name)?.selected).toEqual([selected, custom]);
    }
  });

  it("refuses too long or unknown terms without saving or moving on", async () => {
    const user = await newcomer();
    await setProfile(user, { onboardingStep: 3 });
    expect(
      await fieldsOf(() => question(user, 3, { wanted_fields: ["Informatik"], wanted_fields_extra: "x".repeat(81) })),
    ).toEqual({
      wanted_fields_extra: ["Höchstens 100 Begriffe mit jeweils 80 Zeichen."],
    });
    const many = Array.from({ length: 101 }, (_, i) => String(i)).join(",");
    expect(await fieldsOf(() => question(user, 3, { wanted_fields_extra: many }))).toEqual({
      wanted_fields_extra: ["Höchstens 100 Begriffe mit jeweils 80 Zeichen."],
    });
    expect(await fieldsOf(() => question(user, 3, { wanted_fields: ["Not a suggestion"] }))).toEqual({
      wanted_fields: ["Bitte eine gültige Auswahl treffen. Not a suggestion ist keine gültige Auswahl."],
    });
    const profile = await profileOf(user);
    expect(profile.onboardingStep).toBe(3);
    expect(profile.wantedFields).toEqual([]);
  });

  it("asks for job types and fields on one step; old step 3 resumes there", async () => {
    const user = await newcomer();
    await setProfile(user, { onboardingStep: 2, onboardingCvData: { _step_done: true } });
    expect((await data(user, "/onboarding?step=2")).groups?.map((group) => group.field)).toEqual([
      "wanted_job_types",
      "wanted_fields",
    ]);
    const next = await question(user, 2, {
      wanted_job_types: ["Praktikum"],
      wanted_fields: ["Forschung"],
      wanted_fields_extra: "Neuroinformatik",
    });
    expect(next.redirect).toBe("/onboarding?step=4");
    const profile = await profileOf(user);
    expect([profile.wantedJobTypes, profile.wantedFields, profile.onboardingStep]).toEqual([
      ["Praktikum"],
      ["Forschung", "Neuroinformatik"],
      4,
    ]);
    await setProfile(user, { onboardingStep: 3 });
    expect((await data(user, "/onboarding")).step).toBe(2);
    expect([resumeStep(1), resumeStep(3), resumeStep(4), resumeStep(5)]).toEqual([1, 2, 4, 4]);
  });

  it("step 4 saves Wohnort and Umkreis; remote and km exclude each other; the home is geocoded", async () => {
    const user = await newcomer();
    await setProfile(user, { onboardingStep: 4 });
    expect((await data(user, "/onboarding?step=4")).place?.radii).toEqual(["25", "50", "100", "remote"]);
    const next = await question(user, 4, { excluded_keywords: ["Consulting"], city: " Tübingen ", radius: "25" });
    expect(next.redirect).toBe("/onboarding/finish");
    expect(await homeGeocodes(user)).toBe(1);
    let profile = await profileOf(user);
    expect([profile.city, profile.searchRadiusKm, profile.excludedKeywords]).toEqual(["Tübingen", 25, ["Consulting"]]);
    expect(profile.onboardingCvData._questions_done).toBe(true);
    await question(user, 4, { radius: "remote" });
    profile = await profileOf(user);
    expect([profile.workModePreference, profile.searchRadiusKm, profile.city]).toEqual(["remote", null, "Tübingen"]);
    await question(user, 4, { radius: "10" });
    profile = await profileOf(user);
    expect([profile.workModePreference, profile.searchRadiusKm]).toEqual(["", 10]);
    // A radius saved before the options changed stays selectable.
    const place = (await data(user, "/onboarding?step=4")).place;
    expect(place).toEqual({ city: "Tübingen", radius: "10", radii: ["10", "25", "50", "100", "remote"] });
    expect(await fieldsOf(() => question(user, 4, { radius: "7" }))).toEqual({
      radius: ["Bitte eine gültige Auswahl treffen. 7 ist keine gültige Auswahl."],
    });
  });

  it("only moves onboarding_step forward", async () => {
    const user = await newcomer();
    await setProfile(user, { onboardingStep: 4 });
    await question(user, 1, { first_name: "Ada" });
    expect((await profileOf(user)).onboardingStep).toBe(4);
    await question(user, 2, { action: "later" });
    expect((await profileOf(user)).onboardingCvData._questions_done).toBe(true);
    expect(await postponeQuestions(ctxFor(await newcomer()))).toEqual({ redirect: "/onboarding/finish" });
  });
});

describe("the page", () => {
  it("never calls the AI, and shows the saved profile in the preview", async () => {
    const user = await newcomer({ firstName: "Ada" });
    await setProfile(user, { wantedFields: ["Forschung"], city: "Tübingen" });
    for (const path of ["/onboarding?step=1", "/onboarding/cv", "/onboarding/review", "/onboarding/finish"])
      expect((await data(user, path)).stage).toBe(path.includes("/onboarding/") ? path.split("/")[2] : "question");
    expect(fake.calls).toEqual([]);
    const preview = (await data(user, "/onboarding?step=2")).preview;
    expect(preview).toMatchObject({ name: "Ada", wantedFields: ["Forschung"], city: "Tübingen", radius: "" });
    // address 15 + wishes 5; a first name alone isn't the name item
    expect(preview.percent).toBe(20);
    expect((await data(user, "/onboarding?step=1")).firstName).toBe("Ada");
  });

  it("the preview's headline is the latest degree, else the latest job", async () => {
    const user = await newcomer();
    const profile = await profileOf(user);
    await db.insert(schema.experiences).values([
      { profileId: profile.id, title: "Old", company: "A", start: "2020-01-01" },
      { profileId: profile.id, title: "Data Analyst", company: "Acme", start: "2024-06-01" },
    ]);
    expect((await data(user, "/onboarding?step=1")).preview).toMatchObject({
      headline: "Data Analyst, Acme",
      latest: "Data Analyst, Acme",
    });
    await db.insert(schema.educations).values([
      { profileId: profile.id, institution: "Uni Tübingen", degree: "M.Sc. Cognitive Science", end: "2025-09-01" },
      { profileId: profile.id, institution: "Gymnasium", degree: "Abitur", end: "2019-06-01" },
    ]);
    expect((await data(user, "/onboarding?step=1")).preview.headline).toBe("M.Sc. Cognitive Science, Uni Tübingen");
  });

  it("finishes only towards a path on this site", async () => {
    const user = await newcomer();
    expect((await finishOnboarding(ctxFor(user), { action: "finish", next: "/entdecken" })).redirect).toBe(
      "/entdecken",
    );
    expect((await profileOf(user)).onboardingStep).toBe(5);
    for (const next of ["//evil.example/", "https://evil.example/", "/\\evil.example", ""])
      expect(finishTarget(next)).toBe("/");
    expect(await fieldsOf(() => finishOnboarding(ctxFor(user), {}))).toEqual({
      __all__: ["Bitte prüfe deine Eingaben."],
    });
  });
});

describe("the CV step", () => {
  it("uploads, reads in the background and leads to the review without applying anything", async () => {
    await sharedModel();
    const user = await newcomer();
    const file = new File([makePdf(LONG)], "resume.pdf", { type: "application/pdf" });
    expect(await cvStep(ctxFor(user), { action: "upload" }, file)).toEqual({ redirect: "/onboarding/cv" });
    expect((await data(user, "/onboarding/cv")).cv.read?.state).toBe("pending");
    fake.answer({
      first_name: "Proposed name",
      last_name: "",
      email: "",
      phone: "",
      website: "",
      street: "",
      postal_code: "",
      city: "",
      country: "",
      experience: [],
      education: [],
      skills: ["Python"],
    });
    await drain(cvReadTask);
    const cv = (await data(user, "/onboarding/cv")).cv;
    expect(cv).toMatchObject({ name: "resume.pdf", ready: true, read: { state: "done" } });
    expect(await page(user)).toEqual({ redirect: "/onboarding/review" });
    const profile = await profileOf(user);
    expect(profile.skills).toEqual([]);
    expect((await userRow(user)).firstName).toBe("");
    expect(profile.onboardingCvData.skills).toEqual(["Python"]);
    // Read already: "Erkannte Angaben prüfen" goes straight to the review.
    expect(await cvStep(ctxFor(user), { action: "continue_saved" }, null)).toEqual({ redirect: "/onboarding/review" });
    expect(await cvStep(ctxFor(user), { action: "delete" }, null)).toEqual({
      redirect: "/onboarding/cv",
      notice: "Lebenslauf gelöscht.",
    });
    expect((await profileOf(user)).cvPath).toBe("");
    expect(await cvStep(ctxFor(user), { action: "continue_saved" }, null)).toEqual({ redirect: "/onboarding/cv" });
  });

  it("refuses a missing or wrong file; read_saved reads the stored one again", async () => {
    const user = await newcomer();
    expect(await fieldsOf(() => cvStep(ctxFor(user), { action: "upload" }, null))).toEqual({
      cv: ["Dieses Feld ist zwingend erforderlich."],
    });
    expect(await fieldsOf(() => cvStep(ctxFor(user), { action: "read_saved" }, null))).toEqual({
      cv: ["Dieses Feld ist zwingend erforderlich."],
    });
    await cvStep(ctxFor(user), {}, new File([makePdf(LONG)], "cv.pdf"));
    await drain(cvReadTask); // no AI: the reason is stored
    expect((await data(user, "/onboarding/cv")).cv.read).toMatchObject({ state: "failed" });
    expect(await cvStep(ctxFor(user), { action: "read_saved" }, null)).toEqual({ redirect: "/onboarding/cv" });
    expect((await data(user, "/onboarding/cv")).cv.read?.state).toBe("pending");
  });

  it("skip marks the CV step done without import and goes on to the wishes", async () => {
    const user = await newcomer();
    await cvStep(ctxFor(user), { action: "skip" }, null);
    const profile = await profileOf(user);
    expect(profile.onboardingCvData).toMatchObject({ _step_done: true, _skip_import: true });
    expect(profile.onboardingStep).toBe(2);
  });
});

describe("the review", () => {
  const draftCv = {
    first_name: "CV name",
    skills: ["Python"],
    experience: [
      { title: "Engineer", company: "Acme", start: "2022-01", end: "", location: "", description: "Built tools" },
    ],
    _revision: "revision1",
  };

  it("applies the CV draft only when saved; a second save of the same form is stale", async () => {
    const user = await newcomer();
    await setProfile(user, { onboardingCvData: draftCv });
    const review = (await data(user, "/onboarding/review")).review!;
    expect(review.name.first_name).toBe("CV name");
    expect(review.experience).toEqual([
      {
        entry_id: "",
        source_key: "cv:revision1:experience:0",
        title: "Engineer",
        company: "Acme",
        start: "2022-01",
        end: "",
        location: "",
        description: "Built tools",
      },
    ]);
    expect(await db.select().from(schema.experiences)).toEqual([]);
    const fields = reviewFields(review);
    expect(await saveReview(ctxFor(user), fields)).toEqual({
      redirect: "/onboarding?step=2",
      notice: "Profil gespeichert. Du kannst alle Angaben später im Profil ändern.",
    });
    const profile = await profileOf(user);
    expect(profile.skills).toEqual(["Python"]);
    expect(profile.onboardingCvData).toMatchObject({ _reviewed: true, _step_done: true });
    expect((await userRow(user)).firstName).toBe("CV name");
    const saved = await db.select().from(schema.experiences);
    expect(saved.map((e) => [e.title, e.company, e.start, e.end, e.description])).toEqual([
      ["Engineer", "Acme", "2022-01-01", null, "Built tools"],
    ]);
    expect(await fieldsOf(() => saveReview(ctxFor(user), fields))).toEqual({ __all__: [STALE] });
    expect(await db.select().from(schema.experiences)).toHaveLength(1);
    // Reviewed: the CV's proposals are no longer offered.
    const after = (await data(user, "/onboarding/review")).review!;
    expect(after.experience.map((row) => row.entry_id)).toEqual([String(saved[0]!.id)]);
  });

  it("saves inline without moving on, and checks each field", async () => {
    const user = await newcomer();
    await setProfile(user, { onboardingStep: 4 });
    const review = (await data(user, "/onboarding/review")).review!;
    const fields = {
      ...reviewFields(review, "save_inline"),
      "contact-email": "nope",
      "contact-website": "linkedin.com/in/ada",
      "preferences-skills": Array.from({ length: 201 }, (_, i) => `S${i}`).join("\n"),
      "experience-TOTAL_FORMS": "2",
      "experience-INITIAL_FORMS": "0",
      "experience-0-title": "Analyst",
      "experience-0-company": "",
      "experience-0-start": "2024-13",
      "experience-1-title": "",
    };
    expect(await fieldsOf(() => saveReview(ctxFor(user), fields))).toEqual({
      "contact-email": ["Bitte gültige E-Mail-Adresse eingeben."],
      "preferences-skills": ["Höchstens 200 Begriffe mit jeweils 80 Zeichen."],
      "experience-0-company": ["Dieses Feld ist zwingend erforderlich."],
      "experience-0-start": ["Bitte ein gültiges Datum eingeben."],
    });
    const valid = {
      ...reviewFields(review, "save_inline"),
      "contact-website": "linkedin.com/in/ada",
      "contact-city": "Tübingen",
      "preferences-skills": "Python, SQL\nEnglisch C1",
      "education-TOTAL_FORMS": "1",
      "education-INITIAL_FORMS": "0",
      "education-0-institution": "Uni",
      "education-0-start": "2023-10",
      "education-0-end": "2021-01",
    };
    expect(await fieldsOf(() => saveReview(ctxFor(user), valid))).toEqual({
      "education-0-end": ["Das Ende liegt vor dem Anfang."],
    });
    valid["education-0-end"] = "2025-09";
    expect(await saveReview(ctxFor(user), valid)).toEqual({ saved: true, notice: "Profil gespeichert" });
    const profile = await profileOf(user);
    expect([profile.website, profile.city, profile.skills, profile.onboardingStep]).toEqual([
      "https://linkedin.com/in/ada",
      "Tübingen",
      ["Python", "SQL", "Englisch C1"],
      4,
    ]);
    expect(await homeGeocodes(user)).toBe(1);
    const [education] = await db.select().from(schema.educations);
    expect([education?.start, education?.end]).toEqual(["2023-10-01", "2025-09-01"]);
  });

  it("edits and deletes only the user's own entries", async () => {
    const user = await newcomer();
    const other = await newcomer();
    const [entry] = await db
      .insert(schema.experiences)
      .values({ profileId: (await profileOf(other)).id, title: "Private", company: "Other", start: "2022-01-01" })
      .returning();
    const review = (await data(user, "/onboarding/review")).review!;
    const fields = {
      ...reviewFields(review),
      "experience-TOTAL_FORMS": "1",
      "experience-INITIAL_FORMS": "0",
      "experience-0-entry_id": String(entry!.id),
      "experience-0-title": "Intrusion",
      "experience-0-company": "Other",
      "experience-0-start": "2022-01",
    };
    expect(await fieldsOf(() => saveReview(ctxFor(user), fields))).toEqual({ __all__: [ENTRY_GONE] });
    expect(await fieldsOf(() => saveReview(ctxFor(user), { ...fields, "experience-0-DELETE": "on" }))).toEqual({
      __all__: [ENTRY_GONE],
    });
    const [kept] = await db.select().from(schema.experiences).where(eq(schema.experiences.id, entry!.id));
    expect(kept?.title).toBe("Private");
    // Nothing of the refused save was written.
    expect((await profileOf(user)).onboardingCvData).toEqual({});
  });

  it("updates, deletes and adds the user's entries; an identical new row is not added twice", async () => {
    const user = await newcomer();
    const profile = await profileOf(user);
    const [mine] = await db
      .insert(schema.experiences)
      .values({ profileId: profile.id, title: "Research Intern", company: "Institute", start: "2025-02-01" })
      .returning();
    const [gone] = await db
      .insert(schema.educations)
      .values({ profileId: profile.id, institution: "Old school", start: "2010-01-01" })
      .returning();
    const review = (await data(user, "/onboarding/review")).review!;
    const fields: Fields = {
      ...reviewFields(review, "save_inline"),
      "experience-0-title": "Edited research role",
      "education-0-DELETE": "on",
      "experience-TOTAL_FORMS": "3",
      "experience-1-title": "Data Analyst",
      "experience-1-company": "Other",
      "experience-1-start": "2024-06",
      "experience-2-title": "Data Analyst",
      "experience-2-company": "Other",
      "experience-2-start": "2024-06",
    };
    await saveReview(ctxFor(user), fields);
    const rows = await db.select().from(schema.experiences).where(eq(schema.experiences.profileId, profile.id));
    expect(rows.map((row) => [row.id === mine!.id, row.title]).sort()).toEqual([
      [false, "Data Analyst"],
      [true, "Edited research role"],
    ]);
    expect(await db.select().from(schema.educations).where(eq(schema.educations.id, gone!.id))).toEqual([]);
  });

  it("keeps saved entries editable and appends only proposals that differ (draft rules)", async () => {
    const user = await newcomer({ firstName: "Ada" });
    const profile = await profileOf(user);
    const [experience] = await db
      .insert(schema.experiences)
      .values({
        profileId: profile.id,
        title: "Research Intern",
        company: "Institute",
        start: "2025-02-01",
        end: "2025-08-01",
        location: "Tübingen",
        description: "My corrected description",
      })
      .returning();
    const [education] = await db
      .insert(schema.educations)
      .values({
        profileId: profile.id,
        degree: "M.Sc. Cognitive Science",
        institution: "University",
        start: "2023-10-01",
        end: "2025-09-01",
      })
      .returning();
    const other = await newcomer();
    await db.insert(schema.experiences).values({
      profileId: (await profileOf(other)).id,
      title: "Foreign role",
      company: "Private",
      start: "2024-01-01",
    });
    await setProfile(user, {
      onboardingCvData: {
        experience: [
          { title: "research intern", company: "Institute", start: "2025-02", description: "Old CV wording" } as never,
          { title: "Data Analyst", company: "Other employer", start: "2024-06", end: "2025-01" } as never,
        ],
        education: [
          { degree: "M.Sc. Cognitive Science", institution: "University", start: "2023-10", end: "2025-09" } as never,
        ],
      },
    });
    const review = (await data(user, "/onboarding/review")).review!;
    expect(review.experience.map((row) => [row.entry_id, row.title, row.start, row.description])).toEqual([
      [String(experience!.id), "Research Intern", "2025-02", "My corrected description"],
      ["", "Data Analyst", "2024-06", ""],
    ]);
    expect(review.education.map((row) => [row.entry_id, row.end])).toEqual([[String(education!.id), "2025-09"]]);
    expect(JSON.stringify(review)).not.toContain("Foreign role");

    // Reviewed: proposals are gone; a change to a saved row changes the version.
    await setProfile(user, { onboardingCvData: { _reviewed: true, experience: [{ title: "Discarded" } as never] } });
    const before = (await data(user, "/onboarding/review")).review!;
    expect(before.experience).toHaveLength(1);
    await db
      .update(schema.experiences)
      .set({ description: "Changed" })
      .where(eq(schema.experiences.id, experience!.id));
    const after = (await data(user, "/onboarding/review")).review!;
    expect(after.version).not.toBe(before.version);
    expect(after.experience[0]?.description).toBe("Changed");
  });

  it("the draft prefers saved values and adds proposals only where the profile is empty", () => {
    const base = {
      firstName: "Ada",
      lastName: "",
      profile: {
        email: "",
        phone: "+49 7071",
        website: "",
        street: "",
        postal_code: "",
        city: "",
        country: "",
        searchNotes: "",
        skills: ["Python"],
        wantedJobTypes: [],
        wantedFields: [],
        excludedKeywords: [],
        onboardingCvData: {
          first_name: "Other",
          last_name: "Lovelace",
          phone: "1",
          city: "Tübingen",
          skills: ["python", "SQL"],
        },
      },
      experience: [],
      education: [],
      skillsLimit: 200,
    };
    const draft = draftFor(base);
    expect([draft.first_name, draft.last_name, draft.phone, draft.city, draft.skills]).toEqual([
      "Ada",
      "Lovelace",
      "+49 7071",
      "Tübingen",
      ["Python", "SQL"],
    ]);
    const skipped = draftFor({
      ...base,
      profile: { ...base.profile, onboardingCvData: { ...base.profile.onboardingCvData, _skip_import: true } },
    });
    expect([skipped.last_name, skipped.city, skipped.skills]).toEqual(["", "", ["Python"]]);
    expect(draftVersion(draft)).toBe(draftVersion(draftFor(base)));
    expect(draftVersion(draft)).not.toBe(draftVersion(skipped));
  });
});

// ---- The route ----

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

function event(user: User | null, path: string, body?: FormData | URLSearchParams) {
  const url = new URL(`http://app.test${path}`);
  const { jar, cookies } = fakeCookies();
  const stage = url.pathname.split("/")[2];
  return {
    jar,
    event: {
      request: new Request(url, body ? { method: "POST", body } : {}),
      url,
      params: stage === undefined ? {} : { stage },
      cookies,
      locals: { user: user ? ctxFor(user).user : null, session: null },
      depends: () => {},
      setHeaders: () => {},
    } as never,
  };
}

async function thrown(fn: () => unknown): Promise<unknown> {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected a throw");
}

describe("route", () => {
  it("loads each stage, resumes, keeps old links and refuses unknown ones", async () => {
    const user = await newcomer();
    expect(((await load(event(user, "/onboarding?step=1").event)) as { page: OnboardingData }).page.stage).toBe(
      "question",
    );
    expect(((await load(event(user, "/onboarding/finish").event)) as { page: OnboardingData }).page.stage).toBe(
      "finish",
    );
    expect(await thrown(() => load(event(user, "/onboarding/chat").event))).toMatchObject({
      status: 303,
      location: "/onboarding/cv",
    });
    expect(await thrown(() => load(event(user, "/onboarding/unknown").event))).toMatchObject({ status: 404 });
    expect(await thrown(() => load(event(user, "/onboarding/question").event))).toMatchObject({ status: 404 });
    await setProfile(user, { onboardingStep: 5 });
    expect(await thrown(() => load(event(user, "/onboarding").event))).toMatchObject({
      status: 303,
      location: "/profile",
    });
    expect(await thrown(() => load(event(null, "/onboarding/cv").event))).toMatchObject({
      status: 303,
      location: "/login?next=%2Fonboarding%2Fcv",
    });
  });

  it("each action saves, flashes and redirects; failures answer 400 with the messages", async () => {
    const user = await newcomer();
    const form = (values: Record<string, string>) => new URLSearchParams(values);
    const failedStep = await actions.question(
      event(user, "/onboarding?/question", form({ step: "1", first_name: "" })).event,
    );
    expect(failedStep).toMatchObject({
      status: 400,
      data: { errors: { first_name: ["Dieses Feld ist zwingend erforderlich."] } },
    });
    const step = event(user, "/onboarding?/question", form({ step: "1", first_name: "Ada" }));
    expect(await thrown(() => actions.question(step.event))).toMatchObject({ status: 303, location: "/onboarding/cv" });
    expect(step.jar.get("flash")).toContain("Gespeichert");

    const upload = new FormData();
    upload.set("action", "upload");
    upload.set("cv", new File(["x"], "cv.exe"));
    expect(await actions.cv(event(user, "/onboarding/cv?/cv", upload).event)).toMatchObject({
      status: 400,
      data: { errors: { cv: [expect.stringContaining("„exe“ ist nicht erlaubt")] } },
    });
    const good = new FormData();
    good.set("action", "upload");
    good.set("cv", new File([makePdf(LONG)], "cv.pdf"));
    expect(await thrown(() => actions.cv(event(user, "/onboarding/cv?/cv", good).event))).toMatchObject({
      status: 303,
      location: "/onboarding/cv",
    });
    expect((await profileOf(user)).cvPath).toBe(`cv/${user.id}/cv.pdf`);

    const review = (await data(user, "/onboarding/review")).review!;
    const inline = new URLSearchParams(reviewFields(review, "save_inline") as Record<string, string>);
    expect(await actions.review(event(user, "/onboarding/review?/review", inline).event)).toEqual({
      saved: true,
      notice: "Profil gespeichert",
    });
    expect(await thrown(() => actions.later(event(user, "/onboarding/cv?/later", form({})).event))).toMatchObject({
      status: 303,
      location: "/onboarding/finish",
    });
    const finish = event(user, "/onboarding/finish?/finish", form({ action: "finish", next: "/jobs/new" }));
    expect(await thrown(() => actions.finish(finish.event))).toMatchObject({ status: 303, location: "/jobs/new" });
    expect(finish.jar.get("flash")).toContain("Dein Profil ist eingerichtet.");
    expect((await profileOf(user)).onboardingStep).toBe(5);
    const [row] = await db
      .select()
      .from(schema.profiles)
      .where(and(eq(schema.profiles.userId, user.id), eq(schema.profiles.onboardingStep, 5)));
    expect(row).toBeTruthy();
  });
});
