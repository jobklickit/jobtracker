// The analysis pipeline, part 1:
// word matching,
// skill groups, verdicts and wishes against vectors recorded from the old code; the AI extraction after a parse, the
// Abgleich, its failures, "Erfülle ich", the list's fit score and Start's ?skill= filter against a real database,
// every model call answered by the fake.
import { readFileSync } from "node:fs";
import type { Cookies } from "@sveltejs/kit";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { encryptSecret } from "../src/lib/server/ai/crypto.ts";
import { removeFakeModel, useFakeModel, type FakeCall, type FakeModel } from "../src/lib/server/ai/fake.ts";
import { EXTRACT_PROMPT } from "../src/lib/server/ai/tasks/extract.ts";
import { FIT_PROMPT, materialBlocks } from "../src/lib/server/ai/tasks/profile-fit.ts";
import { WISHES_PROMPT } from "../src/lib/server/ai/tasks/match-wishes.ts";
import { fill } from "../src/lib/server/ai/tasks/digest.ts";
import * as t from "../src/lib/server/db/schema/index.ts";
import { NotFoundError, ValidationError } from "../src/lib/server/errors.ts";
import {
  checkedFit,
  checkedWishes,
  confirmSkill,
  MATCH_FAILED,
  NOT_CURRENT,
  requestMatch,
  startMatchOnVisit,
} from "../src/lib/server/features/analysis/fit.ts";
import { found, highlight } from "../src/lib/server/features/analysis/highlight.ts";
import { jobsMissingSkill, passung } from "../src/lib/server/features/analysis/passung.ts";
import { ARCHIVED, NO_AI, reanalyze } from "../src/lib/server/features/analysis/pipeline.ts";
import {
  fitVerdict,
  matchPreferences,
  mentioned,
  skillGroups,
  wishesKey,
  type Category,
} from "../src/lib/server/features/analysis/rules.ts";
import "../src/lib/server/features/analysis/tasks.ts";
import { jobPage } from "../src/lib/server/features/jobs/page.ts";
import { enqueueParse } from "../src/lib/server/features/jobs/tasks.ts";
import { drain, stopBoss } from "../src/lib/server/queue/boss.ts";
import { actions as analysisActions } from "../src/routes/(app)/jobs/[id]/analysis/+page.server.ts";
import { createJob, createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

type Old<T> = T;
const vectors = JSON.parse(readFileSync(new URL("./fixtures/passung.json", import.meta.url), "utf8")) as {
  highlight: { html: string; skills: string[]; out: [string, string[]] }[];
  found: { text: string; skills: string[]; out: string[] }[];
  groups: {
    requirements: { required_skills: { name: string; category: string }[]; optional_skills: typeof Array.prototype };
    skills: string[];
    ai: Record<
      string,
      { status: "belegt" | "teilweise" | "offen"; source: string; evidence: string; note: string }
    > | null;
    groups: Old<{ label: string; skills: Record<string, unknown>[]; inline: boolean }[]>;
    fit: Record<string, unknown> | null;
  }[];
  preferences: {
    profile: { wanted_job_types: string[]; wanted_fields: string[]; excluded_keywords: string[] };
    ad: { title: string; text: string; employment_type: string };
    ai: Record<string, string> | null;
    out: {
      matched: { kind: string; term: string; evidence?: string }[];
      unmentioned: { kind: string; term: string }[];
      excluded: string[];
      total: number;
    };
  }[];
  mentioned: [string, string, boolean][];
  wishes_key: { profile: { wanted_job_types: string[]; wanted_fields: string[] }; out: string }[];
  prompts: { extract: string; fit: string; wishes: string };
};

const LABELS: Record<string, Category> = {
  Ausbildung: "education",
  Erfahrung: "experience",
  Fachwissen: "expertise",
  Technologien: "tools",
  Sprachen: "languages",
  Persönlich: "personal",
  Sonstiges: "other",
};
const KINDS: Record<string, string> = { Stellenart: "jobType", Bereich: "field" };
const wishesOf = (profile: { wanted_job_types: string[]; wanted_fields: string[]; excluded_keywords?: string[] }) => ({
  wantedJobTypes: profile.wanted_job_types,
  wantedFields: profile.wanted_fields,
  excludedKeywords: profile.excluded_keywords ?? [],
});

describe("matching rules (vectors from the old code)", () => {
  it.each(vectors.highlight)("highlight $skills in $html", ({ html, skills, out }) => {
    expect(highlight(html, skills)).toEqual(out);
  });
  it.each(vectors.found)("found $skills in $text", ({ text, skills, out }) => {
    expect(found(text, skills)).toEqual(out);
  });
  it.each(vectors.groups.map((vector, i) => ({ i, ...vector })))("skill groups and verdict #$i", (vector) => {
    const requirements = {
      required: vector.requirements.required_skills,
      optional: vector.requirements.optional_skills,
    } as unknown as Parameters<typeof skillGroups>[0];
    const groups = skillGroups(requirements, vector.skills, vector.ai);
    expect(groups).toEqual(
      vector.groups.map((group) => ({
        category: LABELS[group.label],
        inline: group.inline,
        skills: group.skills.map(({ source: _source, ...skill }) => skill),
      })),
    );
    expect(fitVerdict(groups)).toEqual(vector.fit);
  });
  it.each(vectors.preferences.map((vector, i) => ({ i, ...vector })))("wishes #$i", (vector) => {
    const out = matchPreferences(
      wishesOf(vector.profile),
      { title: vector.ad.title, description: vector.ad.text, employmentType: vector.ad.employment_type },
      vector.ai,
    );
    const kind = <T extends { kind: string }>(items: T[]) => items.map((item) => ({ ...item, kind: KINDS[item.kind] }));
    expect(out).toEqual({
      ...vector.out,
      matched: kind(vector.out.matched),
      unmentioned: kind(vector.out.unmentioned),
    });
  });
  it("mentioned and the wishes key", () => {
    for (const [term, text, result] of vectors.mentioned)
      expect([term, text, mentioned(term, text)]).toEqual([term, text, result]);
    for (const { profile, out } of vectors.wishes_key) expect(wishesKey(wishesOf(profile))).toBe(out);
    // A wish with a hyphen is a literal word (a `\-` escape made the Unicode regex throw).
    expect(mentioned("E-Commerce", "Wir machen E-Commerce.")).toBe(true);
    expect(
      matchPreferences(
        { wantedJobTypes: [], wantedFields: ["Full-Stack"], excludedKeywords: [] },
        { title: "Full-Stack Dev", description: "", employmentType: "" },
      ).matched.map((hit) => hit.term),
    ).toEqual(["Full-Stack"]);
  });
  it("the prompts are the old ones, word for word", () => {
    expect(
      fill(EXTRACT_PROMPT, { url: "https://x.de/j?{a}", page_title: "Data {Engineer}", text: "Ad {text} here" }),
    ).toBe(vectors.prompts.extract);
    expect(
      fill(FIT_PROMPT, {
        requirements: "0. Python\n1. Studium {Informatik}",
        material: materialBlocks({ skills: "Python, SQL", cv: "M.Sc. {x}" }),
      }),
    ).toBe(vectors.prompts.fit);
    expect(
      fill(WISHES_PROMPT, {
        wishes: "0. Praktikum\n1. Informatik",
        title: "Werkstudent {x}",
        posting: "Ad ".repeat(6000).slice(0, 15000),
      }),
    ).toBe(vectors.prompts.wishes);
  });
  it("a fit or a wish counts only with evidence from the named source", () => {
    const blocks = { skills: "Python, SQL", "education-1": "M.Sc. Informatik, TU Berlin" };
    expect(
      checkedFit(
        [
          { requirement: 0, status: "belegt", source: "[education-1]", evidence: "M.Sc. Informatik", note: " ok " },
          { requirement: 1, status: "belegt", source: "skills", evidence: "Kotlin", note: "erfunden" },
          { requirement: 2, status: "teilweise", source: "cv", evidence: "Python", note: "kein CV" },
          { requirement: 7, status: "belegt", source: "skills", evidence: "Python", note: "" },
        ],
        ["Studium Informatik", "Kotlin", "Python"],
        blocks,
      ),
    ).toEqual({
      "Studium Informatik": { status: "belegt", source: "education-1", evidence: "M.Sc. Informatik", note: "ok" },
      Kotlin: { status: "offen", source: "", evidence: "", note: "erfunden" },
      Python: { status: "offen", source: "", evidence: "", note: "kein CV" },
    });
    expect(
      checkedWishes(
        [
          { wish: 0, fits: true, evidence: "Werkstudent" },
          { wish: 1, fits: true, evidence: "Biologie" },
          { wish: 9, fits: true, evidence: "Werkstudent" },
        ],
        ["Werkstudent", "Biologie"],
        "Werkstudent Data Engineering",
      ),
    ).toEqual({ Werkstudent: "Werkstudent" });
  });
});

// --- Against the database ------------------------------------------------------------------------------------------

const AD_TEXT = "Data Engineer (m/w/d) bei Acme in Berlin. Du baust Pipelines mit Python und SQL. Studium Informatik.";
const EXTRACTED = {
  title: "Data Engineer (m/w/d)",
  company: "Acme GmbH",
  location: "Berlin",
  description: "<p>Du baust Pipelines mit Python und SQL.</p><p>Studium Informatik oder vergleichbar.</p>",
  employment_type: "FULL_TIME",
  remote_type: "hybrid",
  salary_min: null,
  salary_max: null,
  salary_currency: "",
  required_skills: [
    { name: "Python", category: "tools" },
    { name: "SQL", category: "tools" },
    { name: "Studium Informatik", category: "education" },
  ],
  optional_skills: [{ name: "Docker", category: "tools" }],
};
// Requirement numbers in the prompt: by category, required before optional.
const NAMES = ["Studium Informatik", "Python", "SQL", "Docker"];

const ENV = ["SHARED_LLM_FREE_TOKENS", "AI_CALLS_PER_HOUR"] as const;
const saved = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));
let fake: FakeModel;
let answers: Record<string, (call: FakeCall) => unknown>;

/** Answers each model call by its schema name; anything else fails like a provider error. */
function answering(call: FakeCall): unknown {
  const answer = call.name ? answers[call.name] : undefined;
  if (!answer) throw new Error(`no answer for ${call.name}`);
  return answer(call);
}

beforeAll(async () => {
  await drain();
});
useCleanDatabase();
beforeEach(() => {
  process.env.SHARED_LLM_FREE_TOKENS = "100000";
  delete process.env.AI_CALLS_PER_HOUR;
  fake = useFakeModel();
  answers = {
    JobFields: () => EXTRACTED,
    ProfileFit: () => ({
      items: [
        { requirement: 0, status: "belegt", source: "education-1", evidence: "M.Sc. Informatik", note: "Studium" },
        { requirement: 2, status: "teilweise", source: "skills", evidence: "Datenbanken", note: "SQL fehlt" },
        { requirement: 3, status: "offen", source: "", evidence: "", note: "" },
      ],
    }),
    WishFits: () => ({ items: [{ wish: 0, fits: true, evidence: "Data Engineer" }] }),
  };
  fake.respond(answering);
});
afterEach(async () => {
  await drain();
  removeFakeModel();
  for (const name of ENV) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});
afterAll(() => stopBoss({ graceful: false }));

async function sharedModel() {
  const values = { provider: "mistral", model: "shared", apiKey: encryptSecret("k") };
  const updated = await db.update(t.llmSettings).set(values).where(isNull(t.llmSettings.userId)).returning();
  if (!updated.length) await db.insert(t.llmSettings).values(values);
}

type User = Awaited<ReturnType<typeof createUser>>;

async function profile(user: User, values: Partial<typeof t.profiles.$inferInsert> = {}, { education = true } = {}) {
  const [row] = await db
    .insert(t.profiles)
    .values({ userId: user.id, skills: ["Python", "Datenbanken"], wantedFields: ["Data Engineering"], ...values })
    .returning();
  if (education)
    await db
      .insert(t.educations)
      .values({ id: 1, profileId: row!.id, degree: "M.Sc. Informatik", institution: "TU Berlin" });
  return row!;
}

/** A job saved `age` days ago whose captured page has only text: the parser guesses, the AI reads it. */
async function captured(user: User, { age = 0, text = AD_TEXT, structuredData = [] as unknown[] } = {}) {
  const created = new Date(Date.now() - age * 24 * 3600_000);
  const job = await createJob(user, { title: "", company: "", createdAt: created });
  await db
    .insert(t.jobSnapshots)
    .values({ jobId: job.id, rawText: text, structuredData, pageTitle: "Data Engineer – Acme", capturedAt: created });
  await enqueueParse(job.id);
  return job;
}

async function result(jobId: number, kind: t.ResultKind) {
  const [row] = await db
    .select()
    .from(t.analysisResults)
    .where(and(eq(t.analysisResults.jobId, jobId), eq(t.analysisResults.kind, kind)));
  return row;
}

async function errorOf(promise: Promise<unknown>, field = "__all__"): Promise<string> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ValidationError);
  return (error as ValidationError).fields[field]![0]!;
}

const callNames = () => fake.calls.map((call) => call.name);
const fitScore = async (jobId: number) =>
  (await db.select({ score: t.jobs.fitScore }).from(t.jobs).where(eq(t.jobs.id, jobId)))[0]!.score;

describe("the AI extraction after a parse", () => {
  it("reads a fresh text-only ad, fills the job and continues with the Abgleich", async () => {
    await sharedModel();
    const user = await createUser();
    await profile(user);
    const job = await captured(user);
    await drain();

    expect(callNames()).toEqual(expect.arrayContaining(["JobFields", "ProfileFit", "WishFits"]));
    expect(fake.calls.find((call) => call.name === "JobFields")!.prompt).toContain("Du baust Pipelines");
    const [analysis] = await db.select().from(t.jobAnalysis).where(eq(t.jobAnalysis.jobId, job.id));
    expect(analysis).toMatchObject({
      source: "llm",
      descriptionSource: "llm",
      llmModel: "mistral:shared",
      company: "Acme GmbH",
      remoteType: "hybrid",
    });
    expect(analysis!.description).toContain("Studium Informatik oder vergleichbar");
    const [stored] = await db.select().from(t.jobs).where(eq(t.jobs.id, job.id));
    expect(stored).toMatchObject({ title: "Data Engineer (m/w/d)", company: "Acme GmbH", location: "Berlin" });
    expect(await result(job.id, "requirements")).toMatchObject({ status: "ready", model: "mistral:shared" });

    // Requirements in the prompt numbered as the page lists them; the material as labelled blocks.
    const fitPrompt = fake.calls.find((call) => call.name === "ProfileFit")!.prompt;
    expect(fitPrompt).toContain(NAMES.map((name, i) => `${i}. ${name}`).join("\n"));
    expect(fitPrompt).toContain("[skills]\nPython, Datenbanken\n\n[education-1]\nM.Sc. Informatik, TU Berlin");

    const section = (await passung(ctxFor(user), job.id))!;
    expect(section).toMatchObject({ fitState: "fresh", wishesState: "fresh", queued: false, errors: [] });
    expect(section.fit).toEqual({
      level: "good",
      total: 3,
      have: ["Studium Informatik", "Python"],
      partial: ["SQL"],
      missing: [],
    });
    const education = section.groups[0]!.skills[0]!;
    expect(education.source).toEqual({ kind: "education", id: 1, title: "M.Sc. Informatik, TU Berlin" });
    expect(section.preferences.matched).toEqual([
      { kind: "field", term: "Data Engineering", evidence: "Data Engineer" },
    ]);
    expect(await fitScore(job.id)).toBeCloseTo(2 / 3);

    // The job page's listing follows; nothing runs any more.
    const page = await jobPage(ctxFor(user), job.id);
    expect(page.processing).toBe(false);
    expect(page.listing!.llmModel).toBe("mistral:shared");
  });

  it("reads the whole page for the requirements the publisher's description leaves out", async () => {
    await sharedModel();
    const user = await createUser();
    await profile(user);
    const description = "<p>Du baust Pipelines.</p>";
    const structuredData = [{ "@type": "JobPosting", title: "Data Engineer", description }];
    answers.JobFields = ({ prompt }) =>
      prompt.includes("Studium Informatik.")
        ? { ...EXTRACTED, title: "Von der Seite", description: "<p>Von der Seite.</p>" }
        : { ...EXTRACTED, required_skills: [], optional_skills: [] };
    const job = await captured(user, { structuredData });
    await drain();

    expect(callNames().filter((name) => name === "JobFields")).toHaveLength(2);
    expect((await passung(ctxFor(user), job.id))!.fit!.total).toBe(3);
    // Only the requirements come from the page: the publisher's text and title stay.
    const [analysis] = await db.select().from(t.jobAnalysis).where(eq(t.jobAnalysis.jobId, job.id));
    expect(analysis).toMatchObject({ title: "Data Engineer", description });
    expect(await startMatchOnVisit(ctxFor(user), job.id)).toBe(false);

    // An empty result from before (migration 0005 marks it outdated) is read again on the next visit.
    await db
      .update(t.analysisResults)
      .set({ status: "stale", data: { required: [], optional: [] } })
      .where(and(eq(t.analysisResults.jobId, job.id), eq(t.analysisResults.kind, "requirements")));
    expect(await startMatchOnVisit(ctxFor(user), job.id)).toBe(true);
    await drain();
    expect(await passung(ctxFor(user), job.id)).toMatchObject({ queued: false, fit: { total: 3 } });
  });

  it("keeps the AI's reading when the same capture is parsed again", async () => {
    await sharedModel();
    const user = await createUser();
    const job = await captured(user);
    await drain();
    const calls = fake.calls.length;
    await reanalyze(ctxFor(user), job.id);
    await drain();
    const [analysis] = await db.select().from(t.jobAnalysis).where(eq(t.jobAnalysis.jobId, job.id));
    expect(analysis).toMatchObject({ source: "llm", descriptionSource: "llm", llmModel: "mistral:shared" });
    expect(fake.calls.length).toBe(calls); // the requirements are current: no second extraction
  });

  it("leaves old jobs alone and stores nothing when no AI is there", async () => {
    await sharedModel();
    const user = await createUser();
    const old = await captured(user, { age: 5 });
    await drain();
    expect(fake.calls).toHaveLength(0);
    expect(await result(old.id, "requirements")).toBeUndefined();

    await db.delete(t.llmSettings);
    const fresh = await captured(user);
    await drain();
    expect(fake.calls).toHaveLength(0);
    expect(await result(fresh.id, "requirements")).toBeUndefined();
    // Read time says why nothing was recognised.
    expect((await passung(ctxFor(user), fresh.id))!.llmUnavailable).toBe(NO_AI);
  });

  it("respects the owner's switch for automatic reading", async () => {
    await sharedModel();
    const user = await createUser();
    await profile(user, { aiParsing: false });
    await captured(user);
    await drain();
    expect(fake.calls).toHaveLength(0);
  });
});

describe("the Abgleich", () => {
  async function oldJob(options: { aiMatching?: boolean } = {}) {
    await sharedModel();
    const user = await createUser();
    await profile(user, { aiParsing: false, aiMatching: options.aiMatching ?? true });
    const job = await captured(user, { age: 5 });
    await drain();
    return { user, job, ctx: ctxFor(user) };
  }

  it("on request reads, compares and checks the wishes of an old job, regardless of its age", async () => {
    const { job, ctx } = await oldJob({ aiMatching: false });
    expect(await requestMatch(ctx, job.id)).toEqual({ queued: true });
    expect((await passung(ctx, job.id))!.queued).toBe(true);
    expect((await jobPage(ctx, job.id)).processing).toBe(true);
    await drain();
    expect(callNames().sort()).toEqual(["JobFields", "ProfileFit", "WishFits"]);
    const section = (await passung(ctx, job.id))!;
    expect(section).toMatchObject({ fitState: "fresh", wishesState: "fresh", queued: false });
    // Everything current: another request has nothing to do.
    expect(await requestMatch(ctx, job.id)).toEqual({ queued: false });
  });

  it("without AI the click says so; a failed run is stored and shown", async () => {
    const { job, ctx } = await oldJob();
    await db.delete(t.llmSettings);
    expect(await errorOf(requestMatch(ctx, job.id))).toBe(NO_AI);

    await sharedModel();
    answers.ProfileFit = () => {
      throw new Error("provider down");
    };
    await requestMatch(ctx, job.id);
    await drain();
    expect(await result(job.id, "fit")).toMatchObject({ status: "failed", error: MATCH_FAILED });
    const section = (await passung(ctx, job.id))!;
    expect(section).toMatchObject({ fitState: "error", queued: false });
    expect(section.errors).toEqual([MATCH_FAILED]);
    // A failed Abgleich is not restarted by the next visit.
    expect(await startMatchOnVisit(ctx, job.id)).toBe(false);
  });

  it("starts on a visit when it is due, once, and never for a foreign job", async () => {
    const { user, job, ctx } = await oldJob();
    const stranger = ctxFor(await createUser());
    expect(await startMatchOnVisit(stranger, job.id)).toBe(false);
    expect(await startMatchOnVisit(ctx, job.id)).toBe(true);
    expect(await startMatchOnVisit(ctx, job.id)).toBe(false); // already running
    await drain();
    expect(callNames().sort()).toEqual(["JobFields", "ProfileFit", "WishFits"]);
    expect(await startMatchOnVisit(ctx, job.id)).toBe(false); // current

    // A user without wishes or material is not asked again on every visit.
    await db.update(t.profiles).set({ wantedFields: [], skills: [] }).where(eq(t.profiles.userId, user.id));
    await db.delete(t.educations);
    expect(await startMatchOnVisit(ctx, job.id)).toBe(false);
  });

  // Each stored result reloads the open page, and each load is a visit: a visit that starts again is an endless loop.
  it.each([
    ["an ad without requirements", {}],
    ["a page without a job description", { description: "" }],
  ])("reads %s once, not on every visit", async (_, fields) => {
    const { job, ctx } = await oldJob();
    answers.JobFields = () => ({ ...EXTRACTED, ...fields, required_skills: [], optional_skills: [] });
    expect(await startMatchOnVisit(ctx, job.id)).toBe(true);
    await drain();
    expect(callNames().sort()).toEqual(["JobFields", "WishFits"]);
    expect(await startMatchOnVisit(ctx, job.id)).toBe(false);
    expect(await passung(ctx, job.id)).toMatchObject({ queued: false, errors: [], fit: null });
  });

  it("does not repeat a failed reading of a changed ad on a visit, only on request", async () => {
    const { job, ctx } = await oldJob();
    await requestMatch(ctx, job.id);
    await drain();
    await db.update(t.jobAnalysis).set({ description: "<p>Neuer Text.</p>" }).where(eq(t.jobAnalysis.jobId, job.id));
    answers.JobFields = () => {
      throw new Error("provider down");
    };
    expect(await startMatchOnVisit(ctx, job.id)).toBe(true);
    await drain();
    expect(await startMatchOnVisit(ctx, job.id)).toBe(false);
    expect((await passung(ctx, job.id))!.errors).toEqual([MATCH_FAILED]);

    answers.JobFields = () => EXTRACTED;
    expect(await requestMatch(ctx, job.id)).toEqual({ queued: true });
    await drain();
    expect(await passung(ctx, job.id)).toMatchObject({ fitState: "fresh", errors: [] });
  });

  it("reads an ad again on request when its last reading failed", async () => {
    const { job, ctx } = await oldJob();
    answers.JobFields = () => ({ ...EXTRACTED, required_skills: [], optional_skills: [] });
    await requestMatch(ctx, job.id);
    await drain();
    await db
      .update(t.analysisResults)
      .set({ status: "failed", error: MATCH_FAILED })
      .where(and(eq(t.analysisResults.jobId, job.id), eq(t.analysisResults.kind, "requirements")));
    expect(await startMatchOnVisit(ctx, job.id)).toBe(false);
    expect(await requestMatch(ctx, job.id)).toEqual({ queued: true });
    await drain();
    expect(await passung(ctx, job.id)).toMatchObject({ queued: false, errors: [] });
  });

  it("never runs for an archived job: not on a visit, on request or with Neu analysieren", async () => {
    const { job, ctx } = await oldJob();
    await db.update(t.jobs).set({ archivedAt: new Date() }).where(eq(t.jobs.id, job.id));
    expect(await startMatchOnVisit(ctx, job.id)).toBe(false);
    expect(await errorOf(requestMatch(ctx, job.id))).toBe(ARCHIVED);
    expect(await errorOf(reanalyze(ctx, job.id))).toBe(ARCHIVED);
    await drain();
    expect(callNames()).toEqual([]);
    await db.update(t.jobs).set({ archivedAt: null }).where(eq(t.jobs.id, job.id));
    expect(await startMatchOnVisit(ctx, job.id)).toBe(true);
  });

  it("does not start on a visit with automatic matching off", async () => {
    const { job, ctx } = await oldJob({ aiMatching: false });
    expect(await startMatchOnVisit(ctx, job.id)).toBe(false);
  });

  it("is the owner's only", async () => {
    const { job } = await oldJob();
    const stranger = ctxFor(await createUser());
    await expect(requestMatch(stranger, job.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(confirmSkill(stranger, job.id, { name: "SQL" })).rejects.toBeInstanceOf(NotFoundError);
    expect(await passung(stranger, job.id)).toBeNull();
  });
});

describe("Erfülle ich", () => {
  it("adds the requirement to the skills once and keeps the fits current", async () => {
    await sharedModel();
    const user = await createUser();
    await profile(user);
    const ctx = ctxFor(user);
    const job = await captured(user);
    await drain();
    const calls = fake.calls.length;

    expect(await confirmSkill(ctx, job.id, { name: "SQL" })).toEqual({ notice: "„SQL“ zu deinen Skills hinzugefügt" });
    expect(await confirmSkill(ctx, job.id, { name: "SQL" })).toEqual({
      notice: "„SQL“ steht schon in deinen Skills",
    });
    const [row] = await db.select().from(t.profiles).where(eq(t.profiles.userId, user.id));
    expect(row!.skills).toEqual(["Python", "Datenbanken", "SQL"]);

    const section = (await passung(ctx, job.id))!;
    expect(section.fitState).toBe("fresh"); // no new Abgleich needed
    expect(section.fit).toMatchObject({ have: ["Studium Informatik", "Python", "SQL"], partial: [] });
    expect(await fitScore(job.id)).toBe(1);
    expect(await startMatchOnVisit(ctx, job.id)).toBe(false);
    await drain();
    expect(fake.calls.length).toBe(calls);

    expect(await errorOf(confirmSkill(ctx, job.id, { name: "Kotlin" }), "name")).toBe(NOT_CURRENT);
    expect(await errorOf(confirmSkill(ctx, job.id, { name: " " }), "name")).toBe("Bitte eine Anforderung auswählen.");
  });

  it("refuses when the skills are full", async () => {
    await sharedModel();
    const user = await createUser();
    await profile(user, { skills: Array.from({ length: 200 }, (_, i) => `Skill ${i}`) });
    const job = await captured(user);
    await drain();
    expect(await errorOf(confirmSkill(ctxFor(user), job.id, { name: "SQL" }), "name")).toBe(
      "Zu lang oder zu viele Skills, bitte im Profil kürzer eintragen.",
    );
  });
});

describe("Start's ?skill= filter", () => {
  it("lists the saved and applied jobs that lack the skill", async () => {
    await sharedModel();
    const user = await createUser();
    await profile(user, { skills: [] }, { education: false });
    answers.ProfileFit = () => ({ items: [] });
    const saved = await captured(user);
    const rejected = await captured(user);
    await drain();
    await db.update(t.jobs).set({ status: "REJECTED" }).where(eq(t.jobs.id, rejected.id));
    const ctx = ctxFor(user);
    expect([...(await jobsMissingSkill(ctx, "  sql "))]).toEqual([saved.id]);
    expect([...(await jobsMissingSkill(ctx, "Docker"))]).toEqual([]); // optional: never "missing"
    expect([...(await jobsMissingSkill(ctxFor(await createUser()), "SQL"))]).toEqual([]);
  });
});

describe("Erneut analysieren", () => {
  it("needs a capture and reports the parse", async () => {
    const user = await createUser();
    const empty = await createJob(user);
    expect(await errorOf(reanalyze(ctxFor(user), empty.id))).toBe("Keine gespeicherte Anzeige zum Analysieren.");
    const job = await captured(user);
    await drain();
    expect(await reanalyze(ctxFor(user), job.id)).toEqual({ notice: "Analyse abgeschlossen" });
    await expect(reanalyze(ctxFor(await createUser()), job.id)).rejects.toBeInstanceOf(NotFoundError);
  });
});

function post(user: User, id: number | string, action: string, fields: Record<string, string>, enhanced = true) {
  const url = new URL(`http://app.test/jobs/${id}/analysis?/${action}`);
  const jar = new Map<string, string>();
  const cookies = {
    get: (name: string) => jar.get(name),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
    serialize: () => "",
  } as unknown as Cookies;
  const headers = enhanced ? { "x-sveltekit-action": "true", accept: "application/json" } : undefined;
  return {
    jar,
    event: {
      request: new Request(url, { method: "POST", body: new URLSearchParams(fields), headers }),
      url,
      params: { id: String(id) },
      cookies,
      locals: { user: ctxFor(user).user, session: null },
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

describe("route /jobs/<id>/analysis", () => {
  it("answers the page's posts, refuses with the form error format, 404s a foreign job", async () => {
    await sharedModel();
    const user = await createUser();
    await profile(user);
    const job = await captured(user);
    await drain();
    expect(await analysisActions.confirm(post(user, job.id, "confirm", { name: "SQL" }).event)).toEqual({
      op: "confirm",
      notice: "„SQL“ zu deinen Skills hinzugefügt",
    });
    expect(await analysisActions.confirm(post(user, job.id, "confirm", { name: "Kotlin" }).event)).toMatchObject({
      status: 400,
      data: { errors: { name: [NOT_CURRENT] } },
    });
    expect(await analysisActions.match(post(user, job.id, "match", {}).event)).toEqual({ op: "match", queued: false });
    const stranger = await createUser();
    expect(
      await thrown(() => analysisActions.confirm(post(stranger, job.id, "confirm", { name: "SQL" }).event)),
    ).toMatchObject({ status: 404 });
    expect(await thrown(() => analysisActions.match(post(user, "1e3", "match", {}).event))).toMatchObject({
      status: 404,
    });
  });

  it("a plain form post returns to the Passung with a toast", async () => {
    await sharedModel();
    const user = await createUser();
    await profile(user);
    const job = await captured(user);
    await drain();
    const { jar, event } = post(user, job.id, "confirm", { name: "SQL" }, false);
    expect(await thrown(() => analysisActions.confirm(event))).toMatchObject({
      status: 303,
      location: `/jobs/${job.id}#passung`,
    });
    expect([...jar.values()].join()).toContain("zu deinen Skills hinzugef");
  });
});
