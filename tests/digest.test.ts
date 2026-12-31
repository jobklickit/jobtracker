// "Das Wichtigste" and "Über <Firma>":
// grounding and marking match vectors recorded from the old code; the requests, the
// worker's runs, stored failures and the job page against a real database, every model call answered by the fake.
import { readFileSync } from "node:fs";
import type { Cookies } from "@sveltejs/kit";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { weekStart } from "../src/lib/server/ai/budget.ts";
import { encryptSecret } from "../src/lib/server/ai/crypto.ts";
import { removeFakeModel, useFakeModel, type FakeModel } from "../src/lib/server/ai/fake.ts";
import { COMPANY_PROMPT } from "../src/lib/server/ai/tasks/company-brief.ts";
import { DIGEST_PROMPT, fill } from "../src/lib/server/ai/tasks/digest.ts";
import * as t from "../src/lib/server/db/schema/index.ts";
import { NotFoundError, ValidationError } from "../src/lib/server/errors.ts";
import {
  cleanCompany,
  COMPANY_FAILED,
  COMPANY_VERSION,
  requestCompany,
} from "../src/lib/server/features/analysis/company.ts";
import {
  cleanDigest,
  DIGEST_FAILED,
  markDescription,
  NO_ROLE,
  requestDigest,
  SUMMARISED,
} from "../src/lib/server/features/analysis/digest.ts";
import { grounded, plainText, wrapFirst } from "../src/lib/server/features/analysis/highlight.ts";
import {
  ARCHIVED,
  enqueueStep,
  LEASE_WAIT,
  listingSettled,
  NO_AI,
  runStep,
} from "../src/lib/server/features/analysis/pipeline.ts";
import { NO_DESCRIPTION, NOT_ANALYSED } from "../src/lib/server/features/analysis/summaries.ts";
import { jobPage } from "../src/lib/server/features/jobs/page.ts";
import { drain, stopBoss } from "../src/lib/server/queue/boss.ts";
import { actions as digestActions } from "../src/routes/(app)/jobs/[id]/digest/+page.server.ts";
import { createJob, createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

type Raw = Parameters<typeof cleanDigest>[0];
const vectors = JSON.parse(readFileSync(new URL("./fixtures/digest.json", import.meta.url), "utf8")) as {
  clean: { name: string; html: string; raw: Raw; out: Record<string, unknown> }[];
  render: {
    name: string;
    html: string;
    digest: Parameters<typeof markDescription>[0];
    skills: string[];
    out: [string, string[]];
  }[];
  wrap_first: { html: string; needle: string; word: boolean; skip: boolean; out: [string, boolean] }[];
  plain_text: [string, string][];
  grounded: [string | null, string, boolean][];
  prompts: { digest: string; company_brief: string };
};

describe("grounding and marking", () => {
  it.each(vectors.clean)("clean: $name", ({ raw, html, out }) => {
    const { version: _version, ...expected } = out;
    expect(cleanDigest(raw, html)).toEqual(expected);
  });
  it.each(vectors.render)("render: $name", ({ digest, html, skills, out }) => {
    expect(markDescription(digest, html, skills)).toEqual(out);
  });
  it.each(vectors.wrap_first)(
    "wrap_first $needle (word $word, headings $skip)",
    ({ html, needle, word, skip, out }) => {
      expect(wrapFirst(html, needle, "[", "]", { word, skipHeadings: skip })).toEqual(out);
    },
  );
  it("plain text and grounded", () => {
    for (const [html, text] of vectors.plain_text) expect(plainText(html)).toBe(text);
    for (const [quote, text, result] of vectors.grounded) expect(grounded(quote, text)).toBe(result);
  });
  it("the prompts are the old ones, word for word", () => {
    expect(fill(DIGEST_PROMPT, { title: "Data Engineer {x}", company: "Erbe", text: "Ad {title} text" })).toBe(
      vectors.prompts.digest,
    );
    expect(fill(COMPANY_PROMPT, { title: "Data Engineer", company: "Erbe {y}", text: "Ad text" })).toBe(
      vectors.prompts.company_brief,
    );
  });
  it("company: facts trimmed, the contact only when the ad names it", () => {
    const ad = "<p>Acme GmbH baut Roboter in Tübingen. Fragen beantwortet Miriam Keller aus dem Recruiting.</p>";
    const raw = {
      about: " Acme baut Roboter. ",
      facts: ["Robotik", "  Sitz   in Tübingen ", "", "x".repeat(80), "zu viel"],
      contact_name: "Miriam  Keller",
      contact_role: " Recruiting ",
    };
    expect(cleanCompany(raw, ad)).toEqual({
      about: "Acme baut Roboter.",
      facts: ["Robotik", "Sitz in Tübingen", "x".repeat(60)],
      contact: { name: "Miriam Keller", role: "Recruiting" },
    });
    expect(cleanCompany({ ...raw, contact_name: "Erika Erfunden" }, ad).contact).toBeNull();
  });
});

const AD =
  "<h3>Aufgaben</h3><p>Du entwickelst <b>ML-Software</b> für Medizingeräte und erstellst die FMEA.</p>" +
  "<p>Wir sind ein tolles Team.</p><p>Bewerbung bis 30.11. über unser Portal. Fragen an Miriam Keller.</p>";
const RAW = {
  role: "Du entwickelst ML-basierte Software für Medizingeräte, einschließlich Validierung und Dokumentation.",
  key_passages: ["erstellst die FMEA"],
  boilerplate: ["Wir sind ein tolles Team.", "erfunden"],
  terms: [{ term: "FMEA", meaning: "Fehlermöglichkeits- und Einflussanalyse.", in_role: "Du bewertest Risiken." }],
};
const BRIEF = {
  about: "Acme baut Roboter.",
  facts: ["Robotik"],
  contact_name: "Miriam Keller",
  contact_role: "Recruiting",
};

const ENV = ["SHARED_LLM_FREE_TOKENS", "AI_CALLS_PER_HOUR"] as const;
const saved = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));
let fake: FakeModel;

useCleanDatabase();
beforeEach(() => {
  process.env.SHARED_LLM_FREE_TOKENS = "100000";
  delete process.env.AI_CALLS_PER_HOUR;
  fake = useFakeModel();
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

/** The shared model (the migration may already hold an empty shared row). */
async function sharedModel() {
  const values = { provider: "mistral", model: "shared", apiKey: encryptSecret("k") };
  const updated = await db.update(t.llmSettings).set(values).where(isNull(t.llmSettings.userId)).returning();
  if (!updated.length) await db.insert(t.llmSettings).values(values);
}

type User = Awaited<ReturnType<typeof createUser>>;

async function setup(
  options: { description?: string; source?: string; age?: number; ai?: boolean; aiParsing?: boolean } = {},
) {
  if (options.ai ?? true) await sharedModel();
  const user = await createUser();
  await db.insert(t.profiles).values({ userId: user.id, aiParsing: options.aiParsing ?? true, skills: ["Python"] });
  const created = new Date(Date.now() - (options.age ?? 0) * 24 * 3600_000);
  const job = await createJob(user, { title: "Data Science Engineer", company: "Erbe", createdAt: created });
  const [snapshot] = await db
    .insert(t.jobSnapshots)
    .values({ jobId: job.id, rawText: "x", capturedAt: created })
    .returning();
  await db.insert(t.jobAnalysis).values({
    jobId: job.id,
    snapshotId: snapshot!.id,
    status: "ready",
    description: options.description ?? AD,
    descriptionSource: options.source ?? "json-ld",
  });
  return { user, job, ctx: ctxFor(user) };
}

async function result(jobId: number, kind: "digest" | "company_brief") {
  const [row] = await db
    .select()
    .from(t.analysisResults)
    .where(and(eq(t.analysisResults.jobId, jobId), eq(t.analysisResults.kind, kind)));
  return row;
}

async function errorOf(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ValidationError);
  return (error as ValidationError).fields.__all__![0]!;
}

const usageRows = (user: User) => db.select().from(t.aiUsage).where(eq(t.aiUsage.userId, user.id));

describe("digest", () => {
  it("is grounded, stored once and shown marked on the job page", async () => {
    const { user, job, ctx } = await setup();
    let page = await jobPage(ctx, job.id);
    expect(page.digest).toMatchObject({ state: "missing", canGenerate: true, auto: true, queued: false });

    fake.answer(RAW);
    expect(await requestDigest(ctx, job.id)).toEqual({ notice: "" });
    page = await jobPage(ctx, job.id);
    expect(page.digest).toMatchObject({ queued: true, auto: false });
    // A second request while queued adds nothing.
    await requestDigest(ctx, job.id);
    expect(await drain()).toBe(1);

    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.name).toBe("Digest");
    expect(fake.calls[0]!.prompt).toContain("Job: Data Science Engineer at Erbe\nAd:\nAufgaben Du entwickelst");
    const stored = await result(job.id, "digest");
    expect(stored).toMatchObject({ status: "ready", error: "", model: "mistral:shared" });
    expect(stored!.data).toMatchObject({ boilerplate: ["Wir sind ein tolles Team."] }); // the invented one dropped
    const [usage] = await usageRows(user);
    expect(usage).toMatchObject({ action: "digest", automatic: false, jobId: job.id });

    page = await jobPage(ctx, job.id);
    expect(page.digest).toMatchObject({ role: RAW.role, state: "ready", canGenerate: false, auto: false });
    const description = page.listing!.description;
    expect(description).toContain(
      '<span class="key">erstellst die <button type="button" class="term" data-term="0">FMEA</button></span>',
    );
    expect(description).toContain('<span class="boiler">Wir sind ein tolles Team.</span>');
    expect(description).toContain("<h3>Aufgaben</h3>");
    expect(page.listing!.terms).toEqual([
      { term: "FMEA", meaning: "Fehlermöglichkeits- und Einflussanalyse.", inRole: "Du bewertest Risiken." },
    ]);

    // A repeated request answers from the stored summary, without another AI call.
    expect(await requestDigest(ctx, job.id)).toEqual({ notice: SUMMARISED });
    expect(await drain()).toBe(0);
    expect(fake.calls).toHaveLength(1);
  });

  it("waits while the owner's other AI operation holds the shared-key lease, instead of failing", async () => {
    // A fresh job's steps and the page's requests run as parallel tasks; one account has one lease at a time.
    const { job, ctx, user } = await setup();
    const lease = randomUUID();
    await db.insert(t.aiAllowances).values({
      userId: user.id,
      sharedTokensPeriod: weekStart(),
      sharedLease: lease,
      sharedLeaseUntil: new Date(Date.now() + 60_000),
    });
    const wait = { ...LEASE_WAIT };
    Object.assign(LEASE_WAIT, { everyMs: 20, forMs: 5_000 });
    try {
      fake.answer(RAW);
      await requestDigest(ctx, job.id);
      setTimeout(() => {
        void db
          .update(t.aiAllowances)
          .set({ sharedLease: null, sharedLeaseUntil: null })
          .where(eq(t.aiAllowances.sharedLease, lease))
          .then(() => undefined); // a query runs only once awaited
      }, 150);
      expect(await runStep("digest", job.id)).toBe("ready");
      expect(await result(job.id, "digest")).toMatchObject({ status: "ready", error: "" });
      expect(fake.calls).toHaveLength(1);
    } finally {
      Object.assign(LEASE_WAIT, wait);
    }
  });

  it("the same ad text keeps its digest; a changed one makes it stale", async () => {
    const { job, ctx } = await setup();
    fake.answer(RAW);
    await requestDigest(ctx, job.id);
    await drain();
    await db
      .update(t.jobAnalysis)
      .set({ description: `${AD}` })
      .where(eq(t.jobAnalysis.jobId, job.id));
    expect((await jobPage(ctx, job.id)).digest.state).toBe("ready");
    await db
      .update(t.jobAnalysis)
      .set({ description: "<p>Ganz neuer Text.</p>" })
      .where(eq(t.jobAnalysis.jobId, job.id));
    const page = await jobPage(ctx, job.id);
    expect(page.digest).toMatchObject({ state: "stale", role: "", canGenerate: true });
    expect(page.listing!.terms).toEqual([]);
    expect(page.listing!.description).toBe("<p>Ganz neuer Text.</p>");
  });

  it("stores failures for the user to see, without the provider's details", async () => {
    const { job, ctx } = await setup();
    fake.fail(new Error("Private provider details"));
    await requestDigest(ctx, job.id);
    await drain();
    expect(await result(job.id, "digest")).toMatchObject({ status: "failed", error: DIGEST_FAILED, data: null });
    let page = await jobPage(ctx, job.id);
    expect(page.digest).toMatchObject({ state: "error", error: DIGEST_FAILED, canGenerate: true, auto: false });

    // An empty role is a failure too; a later request may succeed.
    fake.answer({ ...RAW, role: "   " });
    await requestDigest(ctx, job.id);
    await drain();
    expect((await jobPage(ctx, job.id)).digest).toMatchObject({ state: "error", error: NO_ROLE });
    fake.answer(RAW);
    await requestDigest(ctx, job.id);
    await drain();
    page = await jobPage(ctx, job.id);
    expect(page.digest).toMatchObject({ state: "ready", error: "" });
  });

  it("no AI on a request: refused at once and not stored; in a requested run stored", async () => {
    const { job, ctx } = await setup({ ai: false });
    expect(await errorOf(requestDigest(ctx, job.id))).toBe(NO_AI);
    expect(await result(job.id, "digest")).toBeUndefined();
    expect((await jobPage(ctx, job.id)).digest).toMatchObject({ canGenerate: false, auto: false });

    await sharedModel();
    process.env.AI_CALLS_PER_HOUR = "0"; // available, but the hourly limit refuses the call itself
    await requestDigest(ctx, job.id);
    await drain();
    const stored = await result(job.id, "digest");
    expect(stored).toMatchObject({ status: "failed" });
    expect(stored!.error).toMatch(/KI-Anfragen/);
  });

  it("nothing to summarise: no analysis or no description never calls the AI", async () => {
    const { job, ctx } = await setup({ description: "<p> </p>" });
    expect(await errorOf(requestDigest(ctx, job.id))).toBe(NO_DESCRIPTION);
    expect((await jobPage(ctx, job.id)).digest).toMatchObject({ hasDescription: false, canGenerate: false });
    await db.delete(t.jobAnalysis).where(eq(t.jobAnalysis.jobId, job.id));
    expect(await errorOf(requestDigest(ctx, job.id))).toBe(NOT_ANALYSED);
    expect(fake.calls).toHaveLength(0);
  });

  it("someone else's job is not found", async () => {
    const { job } = await setup();
    const other = ctxFor(await createUser());
    await expect(requestDigest(other, job.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(requestCompany(other, job.id)).rejects.toBeInstanceOf(NotFoundError);
    expect(await result(job.id, "digest")).toBeUndefined();
  });
});

describe("automatic digest", () => {
  it("runs for fresh jobs once after the listing settled; a failure is stored and not retried", async () => {
    const { user, job, ctx } = await setup();
    fake.answer(RAW);
    await listingSettled(job.id);
    await drain();
    expect(fake.calls.map((call) => call.name)).toEqual(["Digest"]); // never the company brief unasked
    expect((await usageRows(user))[0]).toMatchObject({ action: "digest", automatic: true });
    expect((await jobPage(ctx, job.id)).digest.state).toBe("ready");
    await enqueueStep("digest", job.id);
    await drain();
    expect(fake.calls).toHaveLength(1); // current: no second call

    await db.delete(t.analysisResults);
    fake.fail(new Error("provider down"));
    await enqueueStep("digest", job.id);
    await drain();
    expect(await result(job.id, "digest")).toMatchObject({ status: "failed", error: DIGEST_FAILED });
    await enqueueStep("digest", job.id);
    await drain();
    expect(fake.calls).toHaveLength(2); // the worker does not loop on a failure
  });

  it("no AI right now is not stored for an automatic run", async () => {
    const { job, ctx } = await setup();
    process.env.AI_CALLS_PER_HOUR = "0";
    await enqueueStep("digest", job.id);
    await drain();
    expect(await result(job.id, "digest")).toBeUndefined();
    delete process.env.AI_CALLS_PER_HOUR;
    expect((await jobPage(ctx, job.id)).digest).toMatchObject({ state: "missing", auto: true });
  });

  it.each([
    ["an older job", { age: 3 }],
    ["the whole page's text", { source: "page-text" }],
    ["automatic AI switched off", { aiParsing: false }],
    ["no AI", { ai: false }],
    ["no description", { description: "" }],
  ])("skips %s", async (_name, options) => {
    const { job } = await setup(options);
    await enqueueStep("digest", job.id);
    await drain();
    expect(fake.calls).toHaveLength(0);
    expect(await result(job.id, "digest")).toBeUndefined();
  });

  it("an archived job: neither the page, a click nor a waiting task spends an AI call, until it is restored", async () => {
    const { user, job, ctx } = await setup();
    await db.update(t.jobs).set({ archivedAt: new Date() }).where(eq(t.jobs.id, job.id));
    const page = await jobPage(ctx, job.id);
    expect(page.digest).toMatchObject({ canGenerate: false, auto: false });
    expect(page.companyBrief).toMatchObject({ canGenerate: false, auto: false });
    expect(await errorOf(requestDigest(ctx, job.id))).toBe(ARCHIVED);
    expect(await errorOf(requestCompany(ctx, job.id))).toBe(ARCHIVED);
    // A request that slipped in while the job was archived ends instead of running.
    await db.insert(t.analysisResults).values({ jobId: job.id, kind: "digest", status: "pending" });
    expect(await runStep("digest", job.id, { anyAge: true })).toBe("skipped");
    expect((await result(job.id, "digest"))?.status).toBe("missing");
    expect(fake.calls).toHaveLength(0);
    expect(await usageRows(user)).toHaveLength(0);

    await db.update(t.jobs).set({ archivedAt: null }).where(eq(t.jobs.id, job.id));
    expect((await jobPage(ctx, job.id)).digest).toMatchObject({ canGenerate: true, auto: true });
  });

  it("switched-off automatic AI: the page does not start it on its own", async () => {
    const { job, ctx } = await setup({ aiParsing: false });
    const page = await jobPage(ctx, job.id);
    expect(page.digest).toMatchObject({ canGenerate: true, auto: false });
    expect(page.companyBrief).toMatchObject({ canGenerate: true, auto: false });
  });
});

describe("company brief", () => {
  it("is built once, grounds the contact, and is cached", async () => {
    const { user, job, ctx } = await setup();
    expect((await jobPage(ctx, job.id)).companyBrief).toMatchObject({ auto: true, canGenerate: true });
    fake.answer({ ...BRIEF, facts: ["Robotik", "  Sitz   in Tübingen ", "", "x".repeat(80), "zu viel"] });
    await requestCompany(ctx, job.id);
    expect((await jobPage(ctx, job.id)).companyBrief).toMatchObject({ queued: true, auto: false });
    await drain();
    expect(fake.calls[0]!.prompt).toContain("Company: Erbe\nJob: Data Science Engineer\nAd:\nAufgaben");
    expect((await usageRows(user))[0]).toMatchObject({ action: "company_brief", automatic: false });
    const page = await jobPage(ctx, job.id);
    expect(page.companyBrief).toMatchObject({
      about: "Acme baut Roboter.",
      facts: ["Robotik", "Sitz in Tübingen", "x".repeat(60)],
      contact: { name: "Miriam Keller", role: "Recruiting" },
      canGenerate: false,
      auto: false,
    });
    expect(await result(job.id, "company_brief")).toMatchObject({ status: "ready", model: "mistral:shared" });
    expect(await requestCompany(ctx, job.id)).toEqual({ notice: "" });
    expect(await drain()).toBe(0);
    expect(fake.calls).toHaveLength(1);
    expect(COMPANY_VERSION).toBe(1);
  });

  it("drops a contact the ad does not name", async () => {
    const { job, ctx } = await setup();
    fake.answer({ ...BRIEF, contact_name: "Erika Erfunden" });
    await requestCompany(ctx, job.id);
    await drain();
    expect((await jobPage(ctx, job.id)).companyBrief.contact).toBeNull();
  });

  it("stores a failure and does not start it again on its own", async () => {
    const { job, ctx } = await setup();
    fake.fail(new Error("Provider down"));
    await requestCompany(ctx, job.id);
    await drain();
    expect((await jobPage(ctx, job.id)).companyBrief).toMatchObject({
      about: "",
      error: COMPANY_FAILED,
      auto: false,
      canGenerate: true,
    });
    fake.answer({ ...BRIEF, about: " " });
    await requestCompany(ctx, job.id);
    await drain();
    expect((await jobPage(ctx, job.id)).companyBrief.error).toBe("Die KI hat keine Beschreibung der Firma geliefert.");
  });

  it("no AI is reported, not stored; no description, nothing generated", async () => {
    const { job, ctx } = await setup({ ai: false });
    expect(await errorOf(requestCompany(ctx, job.id))).toBe(NO_AI);
    expect(await result(job.id, "company_brief")).toBeUndefined();
    await sharedModel();
    expect((await jobPage(ctx, job.id)).companyBrief.auto).toBe(true);
    await db.update(t.jobAnalysis).set({ description: "" }).where(eq(t.jobAnalysis.jobId, job.id));
    expect(await errorOf(requestCompany(ctx, job.id))).toBe(NO_DESCRIPTION);
    expect((await jobPage(ctx, job.id)).companyBrief.hasDescription).toBe(false);
    expect(fake.calls).toHaveLength(0);
  });
});

/** A form post by `user` to the job's summary actions; `enhanced` like the page's fetch (x-sveltekit-action). */
function post(user: User, id: number | string, action: string, { enhanced = true } = {}) {
  const url = new URL(`http://app.test/jobs/${id}/digest?/${action}`);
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
      request: new Request(url, { method: "POST", body: new URLSearchParams(), headers }),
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

describe("route /jobs/<id>/digest", () => {
  it("answers the page's posts, refuses with the form error format, 404s a foreign job", async () => {
    const { user, job } = await setup();
    fake.respond((call) => (call.name === "Digest" ? RAW : BRIEF));
    expect(await digestActions.digest(post(user, job.id, "digest").event)).toEqual({ op: "digest", notice: "" });
    expect(await digestActions.company(post(user, job.id, "company").event)).toEqual({ op: "company", notice: "" });
    await drain();
    expect(await digestActions.digest(post(user, job.id, "digest").event)).toEqual({
      op: "digest",
      notice: SUMMARISED,
    });

    await db.update(t.jobAnalysis).set({ description: "" }).where(eq(t.jobAnalysis.jobId, job.id));
    expect(await digestActions.digest(post(user, job.id, "digest").event)).toMatchObject({
      status: 400,
      data: { errors: { __all__: [NO_DESCRIPTION] } },
    });
    const stranger = await createUser();
    expect(await thrown(() => digestActions.digest(post(stranger, job.id, "digest").event))).toMatchObject({
      status: 404,
    });
    expect(await thrown(() => digestActions.company(post(user, "1e3", "company").event))).toMatchObject({
      status: 404,
    });
  });

  it("a plain form post returns to the job page with a toast", async () => {
    const { user, job } = await setup();
    await db.update(t.jobAnalysis).set({ description: "" }).where(eq(t.jobAnalysis.jobId, job.id));
    const { jar, event } = post(user, job.id, "digest", { enhanced: false });
    expect(await thrown(() => digestActions.digest(event))).toMatchObject({
      status: 303,
      location: `/jobs/${job.id}#glance`,
    });
    expect([...jar.values()].join()).toContain("Stellenbeschreibung");
  });
});
