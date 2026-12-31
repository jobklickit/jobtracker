// Is the saved ad still online? Against a local server: every host resolves to
// it. Also the batch limit, the daily rhythm, what is never checked, and the live update when the answer changes.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { jobAnalysis, jobs, jobSnapshots } from "../src/lib/server/db/schema/index.ts";
import { env } from "../src/lib/server/env.ts";
import {
  announcesClosed,
  availabilityTask,
  checkListings,
  UNCLEAR,
} from "../src/lib/server/features/jobs/availability.ts";
import { jobPage } from "../src/lib/server/features/jobs/page.ts";
import { fetchSettings } from "../src/lib/server/features/jobs/tasks.ts";
import { CHANNEL } from "../src/lib/server/live/notify.ts";
import { createJob, createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

const DAY = 86_400_000;
let server: http.Server;
let pages: Record<string, (res: http.ServerResponse) => unknown> = {};
let hits: string[] = [];

const html = (body: string) => (res: http.ServerResponse) =>
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
const posting = (title: string) =>
  `<script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", title })}</script>`;

beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    const path = req.url ?? "/";
    hits.push(path);
    const page = pages[path];
    if (page) await page(res);
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fetchSettings.options = {
    port: (server.address() as AddressInfo).port,
    resolve: async () => ["127.0.0.1"],
    isAllowed: () => true,
  };
});

afterAll(async () => {
  fetchSettings.options = {};
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  pages = {};
  hits = [];
});

/** A saved, parsed listing from two days ago. */
async function listing(path = "/jobs/1", overrides: Partial<typeof jobs.$inferInsert> = {}) {
  const user = await createUser();
  const url = `http://jobs.example${path}`;
  const job = await createJob(user, {
    title: "Engineer",
    url,
    canonicalUrl: url,
    status: "APPLIED",
    createdAt: new Date(Date.now() - 2 * DAY),
    ...overrides,
  });
  await db.insert(jobSnapshots).values({ jobId: job.id, source: "fetch", sourceUrl: url, rawText: "Original listing" });
  await db.insert(jobAnalysis).values({ jobId: job.id, status: "ready", description: "<p>Original listing</p>" });
  return Object.assign(job, { user });
}

async function reload(jobId: number) {
  const [row] = await db.select().from(jobs).where(eq(jobs.id, jobId));
  return row!;
}

describe("availability", () => {
  it("marks a gone listing but keeps its data and status", async () => {
    pages["/jobs/1"] = (res) => res.writeHead(410).end();
    const job = await listing();
    const before = await reload(job.id);
    expect(await checkListings()).toBe(1);
    expect(await checkListings()).toBe(0); // once a day
    expect(hits).toEqual(["/jobs/1"]);
    const row = await reload(job.id);
    expect(row.listingUnavailableAt).not.toBeNull();
    expect(row.listingCheckError).toBe("");
    expect(row.status).toBe("APPLIED");
    expect(row.updatedAt).toEqual(before.updatedAt);
    const snapshots = await db.select().from(jobSnapshots).where(eq(jobSnapshots.jobId, job.id));
    expect(snapshots.map((snapshot) => snapshot.rawText)).toEqual(["Original listing"]);
    expect((await jobPage(ctxFor(job.user), job.id)).listingUnavailable).toBe(true);
  });

  it("never reads blocked, rate-limited or failing pages as offline", async () => {
    const job = await listing();
    for (const status of [403, 429, 500]) {
      pages["/jobs/1"] = (res) => res.writeHead(status).end();
      await db.update(jobs).set({ listingCheckedAt: null }).where(eq(jobs.id, job.id));
      await checkListings();
      const row = await reload(job.id);
      expect(row.listingUnavailableAt).toBeNull();
      expect(row.listingCheckError).toBe(
        status === 500
          ? "Die Seite konnte nicht abgerufen werden (HTTP 500). Bitte den Text einfügen."
          : "Diese Seite lässt sich nur im Browser öffnen. Speichere sie mit der Browser-Erweiterung oder füge den Anzeigentext ein.",
      );
    }
  });

  it("reads an explicit notice as offline and a live posting under the same link as back online", async () => {
    pages["/jobs/1"] = html("<main><p>This job is no longer available.</p></main>");
    const job = await listing();
    await checkListings();
    const first = (await reload(job.id)).listingUnavailableAt;
    expect(first).not.toBeNull();

    // Seen offline again: the first time stays.
    await db.update(jobs).set({ listingCheckedAt: null }).where(eq(jobs.id, job.id));
    pages["/jobs/1"] = (res) => res.writeHead(404).end();
    await checkListings();
    expect((await reload(job.id)).listingUnavailableAt).toEqual(first);

    await db.update(jobs).set({ listingCheckedAt: null }).where(eq(jobs.id, job.id));
    pages["/jobs/1"] = html(`${posting("Engineer")}<main><p>Apply now</p></main>`);
    await checkListings();
    const row = await reload(job.id);
    expect(row.listingUnavailableAt).toBeNull();
    expect(row.listingCheckError).toBe("");
  });

  it("calls it unclear without a posting, or when the link leads elsewhere", async () => {
    pages["/jobs/1"] = html("<main><p>Some page about jobs</p></main>");
    pages["/jobs/2"] = (res) => res.writeHead(302, { location: "/careers" }).end();
    pages["/careers"] = html(`${posting("Other")}<main><p>All our jobs</p></main>`);
    const one = await listing("/jobs/1");
    const two = await listing("/jobs/2");
    expect(await checkListings()).toBe(2);
    for (const job of [one, two]) {
      const row = await reload(job.id);
      expect([row.listingUnavailableAt, row.listingCheckError]).toEqual([null, UNCLEAR]);
    }
  });

  it("drops the answer when the user changed the link meanwhile", async () => {
    const job = await listing();
    pages["/jobs/1"] = async (res) => {
      await db.update(jobs).set({ url: "http://jobs.example/jobs/new" }).where(eq(jobs.id, job.id));
      res.writeHead(404).end();
    };
    await checkListings();
    expect((await reload(job.id)).listingUnavailableAt).toBeNull();
  });

  it("skips unparsed, rejected, new and link-less jobs", async () => {
    pages["/jobs/1"] = (res) => res.writeHead(410).end();
    const unparsed = await listing("/jobs/1");
    await db.delete(jobAnalysis).where(eq(jobAnalysis.jobId, unparsed.id));
    const failed = await listing("/jobs/1", { canonicalUrl: "x:2" });
    await db.update(jobAnalysis).set({ status: "failed" }).where(eq(jobAnalysis.jobId, failed.id));
    await listing("/jobs/1", { canonicalUrl: "x:3", status: "REJECTED" });
    await listing("/jobs/1", { canonicalUrl: "x:4", createdAt: new Date(Date.now() - DAY / 2) });
    await listing("/jobs/1", { canonicalUrl: "manual:5", url: "" });
    expect(await checkListings()).toBe(0);
    expect(hits).toEqual([]);
  });

  it("checks three per run, never-checked last, then again after a day", async () => {
    const ids = [];
    for (let index = 1; index <= 4; index++) {
      pages[`/jobs/${index}`] = html(`${posting("Engineer")}<main><p>Apply</p></main>`);
      ids.push((await listing(`/jobs/${index}`)).id);
    }
    await db
      .update(jobs)
      .set({ listingCheckedAt: new Date(Date.now() - 3 * DAY) })
      .where(eq(jobs.id, ids[3]!));
    expect(await checkListings()).toBe(3);
    expect(hits).toEqual(["/jobs/4", "/jobs/1", "/jobs/2"]);
    expect(await checkListings()).toBe(1);
    expect(await checkListings()).toBe(0);
    expect(await checkListings(3, new Date(Date.now() + DAY + 60_000))).toBe(3);
    expect(availabilityTask.cron).toBe("* * * * *");
  });

  it("recognises the closing phrases only as a whole line", () => {
    for (const line of [
      "This position has been filled.",
      "this vacancy has expired",
      "This job posting is no longer available!",
      "Diese Stelle ist nicht mehr verfügbar.",
      "Die Stellenanzeige wurde deaktiviert",
      "STELLE IST BEREITS BESETZT",
      "Position wurde bereits besetzt.",
      "No longer accepting applications",
      "Es werden keine Bewerbungen mehr angenommen.",
    ])
      expect(announcesClosed(`Kopf\n  ${line}  \nFuß`)).toBe(true);
    expect(announcesClosed("Diese Stelle ist nicht mehr verfügbar, aber ähnliche schon.")).toBe(false);
    expect(announcesClosed("Wir suchen dich")).toBe(false);
  });
});

describe("live updates", () => {
  let listener: pg.Client;
  let received: string[] = [];

  beforeAll(async () => {
    listener = new pg.Client(env.postgres);
    await listener.connect();
    listener.on("notification", (message) => received.push(message.payload ?? ""));
    await listener.query(`listen ${CHANNEL}`);
  });
  afterAll(() => listener.end());
  afterEach(() => {
    received = [];
  });

  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

  it("tell the owner only when the listing went offline or came back", async () => {
    pages["/jobs/1"] = (res) => res.writeHead(410).end();
    const job = await listing();
    await checkListings();
    await settle();
    expect(received).toEqual([JSON.stringify({ userId: job.ownerId, topic: "job", id: job.id })]);
    received = [];
    await db.update(jobs).set({ listingCheckedAt: null }).where(eq(jobs.id, job.id));
    await checkListings(); // still gone
    pages["/jobs/1"] = (res) => res.writeHead(500).end();
    await db.update(jobs).set({ listingCheckedAt: null }).where(eq(jobs.id, job.id));
    await checkListings(); // inconclusive
    await settle();
    expect(received).toEqual([]);
  });
});
