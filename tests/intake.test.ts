// Saving jobs, the fetch and parse tasks, URL changes and retries.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { analysisResults, jobAnalysis, jobImports, jobs, jobSnapshots } from "../src/lib/server/db/schema/index.ts";
import { ValidationError } from "../src/lib/server/errors.ts";
import { analyzeJob } from "../src/lib/server/features/jobs/analyze.ts";
import { changeUrl, previewListing, retryImport, saveJob } from "../src/lib/server/features/jobs/intake.ts";
import { isProcessing } from "../src/lib/server/features/jobs/processing.ts";
import { fetchSettings, fetchTask, parseTask, sweep, sweepTask } from "../src/lib/server/features/jobs/tasks.ts";
import { drain, stopBoss } from "../src/lib/server/queue/boss.ts";
import { createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

let server: http.Server;
let pages: Record<string, () => [number, string]> = {};

const LISTING = `<html><head><title>Ignored</title><script type="application/ld+json">${JSON.stringify({
  "@type": "JobPosting",
  title: "Backend-Entwickler (m/w/d)",
  hiringOrganization: { name: "Erbe GmbH" },
  jobLocation: { address: { addressLocality: "Tübingen", addressCountry: "DE" } },
  description: "<p>Wir suchen dich.</p>",
  skills: ["Python"],
  validThrough: "2026-12-31",
})}</script></head><body><main><p>Wir suchen dich.</p></main></body></html>`;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const page = pages[new URL(req.url ?? "/", "http://x").pathname.replace(/(.)\/$/, "$1")];
    if (!page) return res.writeHead(404).end();
    const [status, body] = page();
    res.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fetchSettings.options = {
    port: (server.address() as AddressInfo).port,
    resolve: async () => ["127.0.0.1"],
    isAllowed: () => true,
  };
});

afterEach(async () => {
  pages = {};
  delete process.env.LIMIT_JOBS_PER_USER;
  // Leftover jobs of a test must not run in the next one.
  await drain(fetchTask, parseTask);
});

afterAll(async () => {
  fetchSettings.options = {};
  await stopBoss({ graceful: false });
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const tasks = () => drain(fetchTask, parseTask);

async function errorsOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ValidationError) return error.fields;
    throw error;
  }
  throw new Error("expected a ValidationError");
}

async function jobRow(id: number) {
  const [row] = await db.select({ job: jobs, processing: isProcessing() }).from(jobs).where(eq(jobs.id, id));
  return row!;
}

describe("saving a job", () => {
  it("turns a saved link into a parsed job in the background", async () => {
    pages["/stelle/1"] = () => [200, LISTING];
    const ctx = ctxFor(await createUser());
    const saved = await saveJob(ctx, {
      mode: "link",
      source: "link",
      url: "http://jobs.example/stelle/1/?utm_source=x",
    });
    expect(saved.created).toBe(true);
    let row = await jobRow(saved.id);
    expect(row.job).toMatchObject({ canonicalUrl: "http://jobs.example/stelle/1", title: "", status: "NEW" });
    expect(row.processing).toBe(true);

    await tasks();
    row = await jobRow(saved.id);
    expect(row.processing).toBe(false);
    expect(row.job).toMatchObject({
      title: "Backend-Entwickler (m/w/d)",
      company: "Erbe GmbH",
      location: "Tübingen, DE",
    });
    expect(row.job.updatedAt.getTime()).toBe((await jobRow(saved.id)).job.updatedAt.getTime());
    const [task] = await db.select().from(jobImports).where(eq(jobImports.jobId, saved.id));
    expect(task).toMatchObject({ state: "complete", attempts: 1, error: "" });
    const [analysis] = await db.select().from(jobAnalysis).where(eq(jobAnalysis.jobId, saved.id));
    expect(analysis).toMatchObject({
      status: "ready",
      description: "<p>Wir suchen dich.</p>",
      descriptionSource: "json-ld",
      validThrough: "2026-12-31",
      inputFingerprint: expect.stringMatching(/^v8:\d+$/),
    });
    const [requirements] = await db.select().from(analysisResults).where(eq(analysisResults.jobId, saved.id));
    expect(requirements).toMatchObject({
      kind: "requirements",
      status: "ready",
      data: { required: [{ name: "Python", category: "expertise" }], optional: [] },
    });
  });

  it("finds the saved job again by its canonical URL and keeps its status", async () => {
    const ctx = ctxFor(await createUser());
    const first = await saveJob(ctx, {
      mode: "manual",
      source: "manual",
      url: "https://a.example/j?b=2&a=1",
      title: "T",
      company: "C",
      status: "APPLIED",
    });
    const again = await saveJob(ctx, {
      mode: "link",
      source: "link",
      url: "https://A.example/j/?a=1&b=2&gclid=x",
      status: "NEW",
    });
    expect(again).toEqual({ id: first.id, created: false });
    expect((await jobRow(first.id)).job).toMatchObject({ status: "APPLIED", applicationDate: expect.any(String) });
    // Another user saves the same link as their own job.
    const other = await saveJob(ctxFor(await createUser()), {
      mode: "link",
      source: "link",
      url: "https://a.example/j?a=1&b=2",
    });
    expect(other.created).toBe(true);
  });

  it("validates like the old intake", async () => {
    const ctx = ctxFor(await createUser());
    expect(await errorsOf(saveJob(ctx, { mode: "link", source: "link" }))).toEqual({
      __all__: ["Bitte einen Link eingeben."],
    });
    expect(await errorsOf(saveJob(ctx, { mode: "manual", source: "manual", title: "T" }))).toEqual({
      __all__: ["Bitte Stelle und Firma eingeben."],
    });
    expect(await errorsOf(saveJob(ctx, { mode: "capture", source: "paste", text: "  " }))).toEqual({
      __all__: ["Bitte einen Link oder Anzeigentext eingeben."],
    });
    expect(
      await errorsOf(saveJob(ctx, { mode: "link", source: "link", url: `https://a.example/${"x".repeat(2000)}` })),
    ).toEqual({
      __all__: ["Der Link ist zu lang."],
    });
    expect(await errorsOf(saveJob(ctx, { mode: "link", source: "link", url: "ftp://a.example/" }))).toEqual({
      url: ["Bitte eine gültige Adresse eingeben."],
    });
    expect(
      await errorsOf(
        saveJob(ctx, { mode: "manual", source: "manual", title: "T", company: "C", status: "X" as never }),
      ),
    ).toEqual({ __all__: ["Ungültiger Status."] });
  });

  it("applies the job limit to new jobs only", async () => {
    process.env.LIMIT_JOBS_PER_USER = "1";
    const ctx = ctxFor(await createUser());
    await saveJob(ctx, { mode: "link", source: "link", url: "https://a.example/1" });
    expect(await errorsOf(saveJob(ctx, { mode: "link", source: "link", url: "https://a.example/2" }))).toEqual({
      __all__: ["Höchstens 1 gespeicherte Stellen. Lösche zuerst ältere."],
    });
    expect((await saveJob(ctx, { mode: "link", source: "link", url: "https://a.example/1" })).created).toBe(false);
  });

  it("serialises concurrent saves of the same link", async () => {
    const ctx = ctxFor(await createUser());
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        saveJob(ctx, { mode: "capture", source: "extension", url: "https://a.example/x", text: "Text" }),
      ),
    );
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    // Identical captures add no second snapshot.
    expect(await db.select().from(jobSnapshots)).toHaveLength(1);
  });

  it("keeps captures within the limits", async () => {
    const ctx = ctxFor(await createUser());
    const big = { "@type": "JobPosting", description: "x".repeat(20_001) };
    const { id } = await saveJob(ctx, {
      mode: "capture",
      source: "paste",
      text: "y".repeat(30_005),
      structuredData: big,
      title: "T",
      company: "C",
    });
    const [snapshot] = await db.select().from(jobSnapshots).where(eq(jobSnapshots.jobId, id));
    expect(snapshot!.rawText).toHaveLength(30_000);
    expect(snapshot!.structuredData).toBeNull();
    expect(snapshot!.pageTitle).toBe("T");
    for (const text of ["zwei", "drei", "vier"])
      await saveJob(ctx, { mode: "capture", source: "paste", url: "", text, title: "T", company: "C" }).catch(
        () => null,
      );
    const url = "https://a.example/snap";
    const saved = await saveJob(ctx, { mode: "capture", source: "paste", url, text: "1" });
    for (const text of ["2", "3", "4"]) await saveJob(ctx, { mode: "capture", source: "paste", url, text });
    expect(await db.select().from(jobSnapshots).where(eq(jobSnapshots.jobId, saved.id))).toHaveLength(3);
  });

  it("parses a pasted text without fetching and uses the page text as description", async () => {
    const ctx = ctxFor(await createUser());
    const { id } = await saveJob(ctx, {
      mode: "capture",
      source: "paste",
      pageTitle: "Data Engineer | Firma",
      text: "Absatz <eins>\n\nAbsatz zwei. Befristet auf 2 Jahre.",
    });
    expect(await db.select().from(jobImports)).toHaveLength(0);
    await tasks();
    const [analysis] = await db.select().from(jobAnalysis).where(eq(jobAnalysis.jobId, id));
    expect(analysis).toMatchObject({
      status: "ready",
      source: "page-title",
      descriptionSource: "page-text",
      description: "<p>Absatz &lt;eins&gt;</p><p>Absatz zwei. Befristet auf 2 Jahre.</p>",
      contractTerm: "Befristet, 2 Jahre",
    });
    expect((await jobRow(id)).job.title).toBe("Data Engineer");
  });

  it("never overwrites what the user edited, but follows a newer parse of untouched fields", async () => {
    const ctx = ctxFor(await createUser());
    const { id } = await saveJob(ctx, { mode: "capture", source: "paste", pageTitle: "Erst | X", text: "a" });
    await tasks();
    expect((await jobRow(id)).job.title).toBe("Erst");
    await db.update(jobs).set({ company: "Meine Firma" }).where(eq(jobs.id, id));
    await saveJob(ctx, { mode: "capture", source: "paste", url: "", text: "b" }).catch(() => null);
    await db.insert(jobSnapshots).values({ jobId: id, source: "paste", pageTitle: "Zweit | Y", rawText: "b" });
    await analyzeJob(db, id);
    expect((await jobRow(id)).job).toMatchObject({ title: "Zweit", company: "Meine Firma" });
  });
});

describe("the fetch task", () => {
  it("records a failure with its reason and retries only on request", async () => {
    let status = 403;
    pages["/stelle/2"] = () => [status, status === 200 ? LISTING : ""];
    const ctx = ctxFor(await createUser());
    const { id } = await saveJob(ctx, { mode: "link", source: "link", url: "http://jobs.example/stelle/2" });
    await tasks();
    const [failed] = await db.select().from(jobImports).where(eq(jobImports.jobId, id));
    expect(failed).toMatchObject({ state: "failed", attempts: 1 });
    expect(failed!.error).toContain("nur im Browser öffnen");
    expect((await jobRow(id)).processing).toBe(false);

    status = 200;
    expect(await retryImport(ctx, id)).toBe(true);
    expect(await retryImport(ctx, id)).toBe(false);
    await tasks();
    expect((await db.select().from(jobImports).where(eq(jobImports.jobId, id)))[0]).toMatchObject({
      state: "complete",
      attempts: 2,
    });
    expect((await jobRow(id)).job.title).toBe("Backend-Entwickler (m/w/d)");
    await expect(retryImport(ctxFor(await createUser()), id)).rejects.toThrow("not found");
  });

  it("drops its result when a capture arrived meanwhile", async () => {
    const ctx = ctxFor(await createUser());
    pages["/stelle/3"] = () => [200, LISTING];
    const { id } = await saveJob(ctx, { mode: "link", source: "link", url: "http://jobs.example/stelle/3" });
    await saveJob(ctx, {
      mode: "capture",
      source: "extension",
      url: "http://jobs.example/stelle/3",
      text: "Vom Browser",
    });
    await tasks();
    const snapshots = await db.select().from(jobSnapshots).where(eq(jobSnapshots.jobId, id));
    expect(snapshots.map((s) => s.source)).toEqual(["extension"]);
  });

  it("is re-enqueued by the sweep when the enqueue was lost", async () => {
    const ctx = ctxFor(await createUser());
    pages["/stelle/4"] = () => [200, LISTING];
    const { id } = await saveJob(ctx, { mode: "link", source: "link", url: "http://jobs.example/stelle/4" });
    await drain(fetchTask, parseTask);
    // Simulate a crash: back to pending long ago, and an analysis left behind by an older parser version.
    await db
      .update(jobImports)
      .set({ state: "fetching", updatedAt: new Date(Date.now() - 600_000) })
      .where(eq(jobImports.jobId, id));
    await db.update(jobAnalysis).set({ inputFingerprint: "v7:1" }).where(eq(jobAnalysis.jobId, id));
    expect(await sweep()).toEqual({ fetch: 1, parse: 1 });
    await drain(fetchTask, parseTask, sweepTask);
    expect((await db.select().from(jobAnalysis).where(eq(jobAnalysis.jobId, id)))[0]!.inputFingerprint).toMatch(/^v8:/);
    expect(await sweep()).toEqual({ fetch: 0, parse: 0 });
  });
});

describe("changing the link", () => {
  it("refuses a link another saved job has, and restarts an unfinished fetch", async () => {
    const ctx = ctxFor(await createUser());
    const a = await saveJob(ctx, {
      mode: "manual",
      source: "manual",
      url: "https://a.example/a",
      title: "A",
      company: "C",
    });
    const b = await saveJob(ctx, { mode: "link", source: "link", url: "http://jobs.example/missing" });
    await tasks();
    expect((await db.select().from(jobImports).where(eq(jobImports.jobId, b.id)))[0]!.state).toBe("failed");
    expect(await errorsOf(changeUrl(ctx, b.id, "https://A.example/a/"))).toEqual({
      url: ["Dieser Link gehört bereits zu einer anderen gespeicherten Bewerbung."],
    });
    pages["/stelle/5"] = () => [200, LISTING];
    await changeUrl(ctx, b.id, "http://jobs.example/stelle/5");
    expect((await db.select().from(jobImports).where(eq(jobImports.jobId, b.id)))[0]).toMatchObject({
      state: "pending",
      attempts: 0,
    });
    await tasks();
    expect((await jobRow(b.id)).job).toMatchObject({
      canonicalUrl: "http://jobs.example/stelle/5",
      company: "Erbe GmbH",
    });
    await changeUrl(ctx, a.id, "");
    expect((await jobRow(a.id)).job.canonicalUrl).toMatch(/^manual:/);
    await expect(changeUrl(ctxFor(await createUser()), a.id, "https://x.example/")).rejects.toThrow("not found");
  });
});

describe("preview", () => {
  it("fetches and parses without saving, with errors on the url field", async () => {
    pages["/stelle/6"] = () => [200, LISTING];
    const ctx = ctxFor(await createUser());
    const preview = await previewListing(ctx, "http://jobs.example/stelle/6");
    expect(preview).toMatchObject({
      title: "Backend-Entwickler (m/w/d)",
      company: "Erbe GmbH",
      text: "Wir suchen dich.",
    });
    expect(preview.structuredData).toHaveLength(1);
    expect(await errorsOf(previewListing(ctx, "http://jobs.example/nope"))).toEqual({
      url: ["Die Stellenanzeige ist nicht mehr verfügbar (HTTP 404)."],
    });
    expect(await db.select().from(jobs)).toHaveLength(0);
  });
});
