// Map positions and travel times: the Nominatim
// and openrouteservice clients against injected fakes (no network), the geocode and commute tasks, the events that
// enqueue them, the schedules that catch up, the pacing, the live updates and what the job page says.
import { eq } from "drizzle-orm";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { jobAnalysis, jobs, profiles } from "../src/lib/server/db/schema/index.ts";
import { env } from "../src/lib/server/env.ts";
import { analyzeJob } from "../src/lib/server/features/jobs/analyze.ts";
import { estimateState, homePosition, originKey } from "../src/lib/server/features/jobs/commute.ts";
import {
  commuteRecheckTask,
  commutesDue,
  commuteTask,
  estimateCommute,
  geocodeHome,
  geocodeJob,
  geocodePending,
  geocodeTask,
} from "../src/lib/server/features/jobs/geo.ts";
import { saveDetails } from "../src/lib/server/features/jobs/header.ts";
import { saveJob } from "../src/lib/server/features/jobs/intake.ts";
import { fetchTask, parseTask } from "../src/lib/server/features/jobs/tasks.ts";
import { jobPage } from "../src/lib/server/features/jobs/page.ts";
import { addSnapshot } from "../src/lib/server/features/jobs/snapshots.ts";
import { GeocodingUnavailable, nominatimClient, USER_AGENT } from "../src/lib/server/integrations/geocoding.ts";
import { paced, pacing } from "../src/lib/server/integrations/pacing.ts";
import { drivingMinutes, ORS_URL, RoutingError, routingClient } from "../src/lib/server/integrations/routing.ts";
import { CHANNEL } from "../src/lib/server/live/notify.ts";
import { drain, getBoss, stopBoss } from "../src/lib/server/queue/boss.ts";
import { createJob, createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

type User = Awaited<ReturnType<typeof createUser>>;
const DAY = 86_400_000;
const TASKS = [geocodeTask, commuteTask, parseTask, fetchTask];

// --- Fake providers ------------------------------------------------------------------------------------------------

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let lookups: { url: string; headers: Record<string, string> }[] = [];
let places: (query: string) => Response | Promise<Response>;
let routes: { url: string; headers: Record<string, string>; body: { coordinates: number[][] } }[] = [];
let route: () => Response | Promise<Response>;

const realNominatim = nominatimClient.fetch;
const realRouting = routingClient.fetch;
const queries = () => lookups.map((call) => new URL(call.url).searchParams.get("q"));

beforeAll(() => {
  pacing.delayMs = 0;
  nominatimClient.fetch = async (input, init) => {
    const url = String(input);
    lookups.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
    return places(new URL(url).searchParams.get("q")!);
  };
  routingClient.fetch = async (input, init) => {
    routes.push({
      url: String(input),
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: JSON.parse(String(init?.body)),
    });
    return route();
  };
});

afterAll(async () => {
  // Other test files reuse the queue: leave no keyed job behind.
  const boss = await getBoss();
  for (const task of TASKS) await boss.deleteAllJobs(task.name).catch(() => null);
  pacing.delayMs = 1100;
  nominatimClient.fetch = realNominatim;
  routingClient.fetch = realRouting;
  await stopBoss({ graceful: false });
});

beforeEach(async () => {
  lookups = [];
  routes = [];
  places = () => json([]);
  route = () => json({ routes: [{ summary: { duration: 1201 } }] });
  process.env.ORS_API_KEY = "test-key";
  // Job ids restart with every test: no queued task of an earlier one may hold a key.
  const boss = await getBoss();
  for (const task of TASKS) await boss.deleteAllJobs(task.name).catch(() => null);
});

afterEach(() => {
  delete process.env.ORS_API_KEY;
});

async function queued(task: { name: string }): Promise<string[]> {
  const boss = await getBoss();
  const found = await boss.findJobs(task.name, { queued: true }).catch(() => []);
  return found.map((job) => job.singletonKey ?? "").sort();
}

async function home(user: User, values: Partial<typeof profiles.$inferInsert> = {}) {
  const [profile] = await db
    .insert(profiles)
    .values({ userId: user.id, ...values })
    .returning();
  return profile!;
}

async function reload(jobId: number) {
  const [row] = await db.select().from(jobs).where(eq(jobs.id, jobId));
  return row!;
}

/** A located job and home, both on the map. */
async function commuter() {
  const user = await createUser();
  await home(user, { city: "Home", lat: 48, lon: 9, geocodedFor: "Home" });
  const job = await createJob(user, { title: "Job", location: "Office", lat: 49, lon: 10, geocodedFor: "Office" });
  return { user, job };
}

// --- Providers -----------------------------------------------------------------------------------------------------

describe("Nominatim", () => {
  it("asks for the best match with the app's user agent in German", async () => {
    places = () => json([{ lat: "48.52", lon: "9.06" }]);
    const user = await createUser();
    const job = await createJob(user, { company: "Uniklinikum Tübingen", location: "Tübingen, Germany" });
    expect(await geocodeJob(job.id)).toBe("found");
    expect(lookups).toHaveLength(1);
    expect(lookups[0]!.url).toBe(
      "https://nominatim.openstreetmap.org/search?q=Uniklinikum+T%C3%BCbingen%2C+T%C3%BCbingen%2C+Germany&format=jsonv2&limit=1",
    );
    expect(lookups[0]!.headers["user-agent"]).toBe(USER_AGENT);
    expect(lookups[0]!.headers["user-agent"]).toBe("jobklick.it/0.1 (job application tracker; https://jobklick.it)");
    expect(lookups[0]!.headers["accept-language"]).toBe("de");
  });

  it("treats HTTP errors and unreadable answers as unavailable, an empty list as not found", async () => {
    const user = await createUser();
    for (const answer of [
      () => json({ error: "busy" }, 503),
      () => new Response("<html>", { status: 200 }),
      () => json({ error: "no list" }),
      () => json([{ lat: "x", lon: "9" }]),
      () => Promise.reject(new TypeError("fetch failed")),
    ]) {
      places = answer;
      const job = await createJob(user, { location: "Berlin" });
      await expect(geocodeJob(job.id)).rejects.toBeInstanceOf(GeocodingUnavailable);
      // Left pending: nothing remembered.
      expect((await reload(job.id)).geocodedFor).toBe("");
    }
  });
});

describe("openrouteservice", () => {
  it("sends longitude, latitude and the key as a header, and rounds the duration up", async () => {
    expect(await drivingMinutes([48, 9], [49, 10], "secret")).toBe(21);
    expect(routes[0]!.url).toBe(ORS_URL);
    expect(routes[0]!.url).not.toContain("secret");
    expect(routes[0]!.headers.authorization).toBe("secret");
    expect(routes[0]!.body).toEqual({
      coordinates: [
        [9, 48],
        [10, 49],
      ],
      instructions: false,
      geometry: false,
    });
    route = () => json({ routes: [{ summary: { duration: 0 } }] });
    expect(await drivingMinutes([48, 9], [49, 10], "secret")).toBe(1);
    route = () => json({ routes: [{ summary: { duration: "600" } }] });
    expect(await drivingMinutes([48, 9], [49, 10], "secret")).toBe(10);
  });

  it("turns bad answers, oversized bodies and network errors into RoutingError", async () => {
    for (const answer of [
      () => json({}),
      () => new Response("not json"),
      () => json({ routes: [{ summary: { duration: -1 } }] }),
      () => json({ routes: [{ summary: { duration: "NaN" } }] }),
      () => json({ routes: [{ summary: { duration: 24 * 3600 + 1 } }] }),
      () => json({ error: "quota" }, 429),
      () => new Response(JSON.stringify({ routes: [{ summary: { duration: 60 } }], pad: "x".repeat(64 * 1024) })),
      () => Promise.reject(new TypeError("timeout")),
    ]) {
      route = answer;
      await expect(drivingMinutes([48, 9], [49, 10], "key")).rejects.toBeInstanceOf(RoutingError);
    }
  });
});

describe("pacing", () => {
  it("runs one call per provider at a time, the next 1.1 s (here: 80 ms) after the previous one finished", async () => {
    pacing.delayMs = 80;
    try {
      const log: string[] = [];
      let active = 0;
      let most = 0;
      const call = (name: string) => async () => {
        active += 1;
        most = Math.max(most, active);
        log.push(`${name} start ${Date.now()}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
        log.push(`${name} end ${Date.now()}`);
        active -= 1;
        return name;
      };
      const failing = paced("test", () => Promise.reject(new Error("down")));
      const results = await Promise.all([
        failing.catch(() => "failed"),
        paced("test", call("a")),
        paced("test", call("b")),
      ]);
      expect(results).toEqual(["failed", "a", "b"]);
      expect(most).toBe(1);
      const at = (entry: string) =>
        Number(
          log
            .find((line) => line.startsWith(entry))!
            .split(" ")
            .at(-1),
        );
      expect(at("b start") - at("a end")).toBeGreaterThanOrEqual(75);
      // Another provider does not wait.
      const started = Date.now();
      await paced("other", async () => null);
      expect(Date.now() - started).toBeLessThan(60);
    } finally {
      pacing.delayMs = 0;
    }
  });
});

// --- Job positions -------------------------------------------------------------------------------------------------

describe("geocoding a job", () => {
  it("tries company and location, then the location alone, and remembers the place", async () => {
    places = (query) => (query === "Tübingen, Germany" ? json([{ lat: "48.52", lon: "9.06" }]) : json([]));
    const user = await createUser();
    const job = await createJob(user, { company: "Uniklinikum Tübingen", location: "Tübingen, Germany" });
    const before = await reload(job.id);
    expect(await geocodeJob(job.id)).toBe("found");
    expect(queries()).toEqual(["Uniklinikum Tübingen, Tübingen, Germany", "Tübingen, Germany"]);
    let row = await reload(job.id);
    expect([row.lat, row.lon, row.geocodedFor]).toEqual([48.52, 9.06, "Uniklinikum Tübingen, Tübingen, Germany"]);
    // A background result: "the user changed the job" stays as it was.
    expect(row.updatedAt).toEqual(before.updatedAt);

    lookups = [];
    expect(await geocodeJob(job.id)).toBe("skipped"); // cached
    expect(lookups).toEqual([]);

    await db.update(jobs).set({ location: "Stuttgart" }).where(eq(jobs.id, job.id));
    places = () => Promise.reject(new TypeError("offline"));
    await expect(geocodeJob(job.id)).rejects.toBeInstanceOf(GeocodingUnavailable); // network error: stays pending
    expect((await reload(job.id)).geocodedFor).toBe("Uniklinikum Tübingen, Tübingen, Germany");

    places = () => json([]);
    expect(await geocodeJob(job.id)).toBe("not_found"); // nothing found: remembered, no position
    row = await reload(job.id);
    expect([row.lat, row.lon, row.geocodedFor]).toEqual([null, null, "Uniklinikum Tübingen, Stuttgart"]);
  });

  it("asks once when there is only a location", async () => {
    const user = await createUser();
    const job = await createJob(user, { location: "Tübingen" });
    expect(await geocodeJob(job.id)).toBe("not_found");
    expect(queries()).toEqual(["Tübingen"]);
  });

  it("clears the position without a request once company and location are gone", async () => {
    const user = await createUser();
    const job = await createJob(user, { lat: 48.5, lon: 9, geocodedFor: "Acme, Berlin" });
    expect(await geocodeJob(job.id)).toBe("cleared");
    expect(lookups).toEqual([]);
    const row = await reload(job.id);
    expect([row.lat, row.lon, row.geocodedFor]).toEqual([null, null, ""]);
  });

  it("drops a result for a place the user changed meanwhile", async () => {
    const user = await createUser();
    const job = await createJob(user, { company: "Acme", location: "Berlin" });
    places = async () => {
      await db.update(jobs).set({ location: "Hamburg" }).where(eq(jobs.id, job.id));
      return json([{ lat: "52.5", lon: "13.4" }]);
    };
    expect(await geocodeJob(job.id)).toBe("skipped");
    const row = await reload(job.id);
    expect([row.lat, row.geocodedFor]).toEqual([null, ""]);
  });

  it("is enqueued when a job with a place is saved, edited or parsed, and never looks up in the request", async () => {
    places = () => json([{ lat: "48.7", lon: "9.1" }]);
    const user = await createUser();
    const ctx = ctxFor(user);
    // Old test_new_job_geocoding_waits_for_worker.
    const saved = await saveJob(ctx, {
      mode: "manual",
      source: "manual",
      title: "WS",
      company: "Bosch",
      location: "Stuttgart",
    });
    expect(lookups).toEqual([]);
    expect(await queued(geocodeTask)).toEqual([`geocode:job:${saved.id}`]);
    await drain(geocodeTask);
    expect((await reload(saved.id)).lat).toBe(48.7);

    // A title edit is not a new place; a location edit is.
    await saveDetails(ctx, saved.id, { title: "Werkstudent" });
    expect(await queued(geocodeTask)).toEqual([]);
    await saveDetails(ctx, saved.id, { location: "Esslingen" });
    expect(await queued(geocodeTask)).toEqual([`geocode:job:${saved.id}`]);
    await drain(geocodeTask, commuteTask);
    expect((await reload(saved.id)).geocodedFor).toBe("Bosch, Esslingen");

    // A link without a place waits for its parse, which fills one in.
    const link = await saveJob(ctx, { mode: "capture", source: "extension", url: "https://jobs.example/1", text: "x" });
    expect(await queued(geocodeTask)).toEqual([]);
    await db.transaction((tx) =>
      addSnapshot(tx, link.id, {
        source: "extension",
        sourceUrl: "https://jobs.example/1",
        pageTitle: "Stelle",
        rawText: "Stelle",
        structuredData: [
          {
            "@type": "JobPosting",
            title: "Entwickler",
            hiringOrganization: { name: "Erbe" },
            jobLocation: { address: { addressLocality: "Tübingen", addressCountry: "DE" } },
            description: "<p>Wir suchen dich.</p>",
          },
        ],
      }),
    );
    await analyzeJob(db, link.id);
    expect((await reload(link.id)).location).toBe("Tübingen, DE");
    expect(await queued(geocodeTask)).toEqual([`geocode:job:${link.id}`]);
    // Parsing again changes no place: nothing new to look up.
    await drain(geocodeTask, commuteTask);
    await analyzeJob(db, link.id, { force: true });
    expect(await queued(geocodeTask)).toEqual([]);
  });

  it("enqueues the travel time once found, only with an openrouteservice key", async () => {
    places = () => json([{ lat: "48.7", lon: "9.1" }]);
    const user = await createUser();
    const a = await createJob(user, { location: "Stuttgart" });
    const b = await createJob(user, { location: "Ulm" });
    await geocodeJob(a.id);
    expect(await queued(commuteTask)).toEqual([`commute:${a.id}`]);
    delete process.env.ORS_API_KEY;
    await geocodeJob(b.id);
    expect(await queued(commuteTask)).toEqual([`commute:${a.id}`]);
  });

  it("the hourly sweep enqueues what is still pending", async () => {
    const user = await createUser();
    const pending = await createJob(user, { company: "Acme", location: "Berlin", geocodedFor: "Acme, Bonn" });
    await createJob(user, { company: "Acme", location: "Köln", geocodedFor: "Acme, Köln" });
    await createJob(user); // no place, nothing remembered
    const cleared = await createJob(user, { geocodedFor: "Acme, Berlin" });
    const users = await Promise.all(Array.from({ length: 12 }, () => createUser()));
    for (const [index, other] of users.entries())
      await home(other, index < 11 ? { city: `Stadt ${index}` } : { city: "Bonn", geocodedFor: "Bonn" });
    expect(await geocodePending()).toEqual({ jobs: 2, homes: 10 });
    const keys = await queued(geocodeTask);
    expect(keys.filter((key) => key.startsWith("geocode:job:"))).toEqual(
      [`geocode:job:${pending.id}`, `geocode:job:${cleared.id}`].sort(),
    );
    expect(keys.filter((key) => key.startsWith("geocode:home:"))).toHaveLength(10);
  });
});

// --- The home address ----------------------------------------------------------------------------------------------

describe("geocoding the home", () => {
  it("looks the address up once", async () => {
    places = () => json([{ lat: "48.47", lon: "8.93" }]);
    const user = await createUser();
    await home(user, { street: "Marktplatz 1", postalCode: "72108", city: "Rottenburg", country: "DE" });
    expect(await geocodeHome(user.id)).toBe("found");
    expect(await geocodeHome(user.id)).toBe("skipped"); // unchanged address: no second lookup
    expect(queries()).toEqual(["Marktplatz 1, 72108 Rottenburg, DE"]);
    const [profile] = await db.select().from(profiles).where(eq(profiles.userId, user.id));
    expect([profile!.lat, profile!.lon, profile!.geocodedFor]).toEqual([
      48.47,
      8.93,
      "Marktplatz 1, 72108 Rottenburg, DE",
    ]);
  });

  it("needs a postal code or city: a country alone is no home", async () => {
    const user = await createUser();
    await home(user, { street: "Hauptstraße 1", country: "Deutschland", lat: 51, lon: 10 });
    expect(await geocodeHome(user.id)).toBe("not_found");
    expect(lookups).toEqual([]);
    const [profile] = await db.select().from(profiles).where(eq(profiles.userId, user.id));
    expect([profile!.lat, profile!.geocodedFor]).toEqual([null, "Hauptstraße 1, Deutschland"]);
  });

  it("leaves the address pending on network errors and skips users without a profile", async () => {
    places = () => Promise.reject(new TypeError("offline"));
    const user = await createUser();
    await home(user, { city: "Tübingen" });
    await expect(geocodeHome(user.id)).rejects.toBeInstanceOf(GeocodingUnavailable);
    expect(await geocodeHome((await createUser()).id)).toBe("skipped");
  });

  it("once found, enqueues a travel time for every job with a location", async () => {
    places = () => json([{ lat: "48.47", lon: "8.93" }]);
    const user = await createUser();
    await home(user, { city: "Rottenburg" });
    const located = await createJob(user, { location: "Tübingen", lat: 48.52, lon: 9.06, geocodedFor: "Tübingen" });
    await createJob(user, { company: "Acme" });
    await createJob(await createUser(), { location: "Ulm" });
    await geocodeHome(user.id);
    expect(await queued(commuteTask)).toEqual([`commute:${located.id}`]);
    await drain(commuteTask);
    expect((await reload(located.id)).commuteMinutes).toBe(21);
    // The page draws home and the routes start there.
    const page = await jobPage(ctxFor(user), located.id);
    expect(page.home).toMatchObject({ lat: 48.47, lon: 8.93 });
    expect(page.commute).toMatchObject({ minutes: 21, current: true, estimate: "current" });
  });
});

// --- Travel times ------------------------------------------------------------------------------------------------

describe("travel times", () => {
  it("keeps an estimate for its route and makes a new one when the home changes", async () => {
    const { user, job } = await commuter();
    expect(await estimateCommute(job.id)).toBe("estimated");
    expect(await estimateCommute(job.id)).toBe("skipped");
    expect(routes).toHaveLength(1);
    expect(routes[0]!.body.coordinates).toEqual([
      [9, 48],
      [10, 49],
    ]);
    const row = await reload(job.id);
    expect(row).toMatchObject({
      commuteMinutes: 21,
      commuteMode: "car",
      commuteError: "",
      commuteOrigin: '["Home", 48.0, 9.0]',
      commuteDestination: '["Office", 49.0, 10.0]',
    });
    expect((await jobPage(ctxFor(user), job.id)).commute.current).toBe(true);

    await db.update(profiles).set({ city: "New home" }).where(eq(profiles.userId, user.id));
    expect((await jobPage(ctxFor(user), job.id)).commute.current).toBe(false);
    expect(await estimateCommute(job.id)).toBe("skipped"); // the new home is not on the map yet
    await db.update(profiles).set({ geocodedFor: "New home" }).where(eq(profiles.userId, user.id));
    route = () => json({ routes: [{ summary: { duration: 1800 } }] });
    expect(await estimateCommute(job.id)).toBe("estimated");
    expect((await reload(job.id)).commuteMinutes).toBe(30);
    await db.update(jobs).set({ location: "New office" }).where(eq(jobs.id, job.id));
    expect((await jobPage(ctxFor(user), job.id)).commute.current).toBe(false);
  });

  it("stores a failure and tries again after a day", async () => {
    const { user, job } = await commuter();
    route = () => json({ error: "quota" }, 429);
    expect(await estimateCommute(job.id)).toBe("failed");
    expect(await estimateCommute(job.id)).toBe("skipped");
    let row = await reload(job.id);
    expect([row.commuteMinutes, row.commuteError]).toEqual([null, "Fahrzeit aktuell nicht verfügbar"]);
    expect((await jobPage(ctxFor(user), job.id)).commute).toMatchObject({ current: false, estimate: "failed" });
    await db
      .update(jobs)
      .set({ commuteCheckedAt: new Date(Date.now() - 2 * DAY) })
      .where(eq(jobs.id, job.id));
    route = () => json({ routes: [{ summary: { duration: 1200 } }] });
    expect(await estimateCommute(job.id)).toBe("estimated");
    row = await reload(job.id);
    expect([row.commuteMinutes, row.commuteError]).toEqual([20, ""]);
  });

  it("renews an estimate after 30 days", async () => {
    const { job } = await commuter();
    await estimateCommute(job.id);
    await db
      .update(jobs)
      .set({ commuteCheckedAt: new Date(Date.now() - 29 * DAY) })
      .where(eq(jobs.id, job.id));
    expect(await estimateCommute(job.id)).toBe("skipped");
    await db
      .update(jobs)
      .set({ commuteCheckedAt: new Date(Date.now() - 31 * DAY) })
      .where(eq(jobs.id, job.id));
    expect(await estimateCommute(job.id)).toBe("estimated");
  });

  it("does nothing without a key or without both positions", async () => {
    const { user, job } = await commuter();
    delete process.env.ORS_API_KEY;
    expect(await estimateCommute(job.id)).toBe("skipped");
    process.env.ORS_API_KEY = "test-key";
    await db.update(jobs).set({ lat: null }).where(eq(jobs.id, job.id));
    expect(await estimateCommute(job.id)).toBe("skipped");
    await db.update(jobs).set({ lat: 49 }).where(eq(jobs.id, job.id));
    await db.update(profiles).set({ lon: null }).where(eq(profiles.userId, user.id));
    expect(await estimateCommute(job.id)).toBe("skipped");
    await db.update(profiles).set({ lon: 9, lat: 91 }).where(eq(profiles.userId, user.id));
    expect(await estimateCommute(job.id)).toBe("skipped");
    expect(routes).toEqual([]);
  });

  it("drops an answer for a home that moved meanwhile", async () => {
    const { user, job } = await commuter();
    route = async () => {
      await db.update(profiles).set({ lat: 47 }).where(eq(profiles.userId, user.id));
      return json({ routes: [{ summary: { duration: 600 } }] });
    };
    expect(await estimateCommute(job.id)).toBe("skipped");
    expect((await reload(job.id)).commuteCheckedAt).toBeNull();
  });

  it("the recheck enqueues estimates due by age, least recently checked first, ten at a time", async () => {
    const { user, job: fresh } = await commuter();
    await estimateCommute(fresh.id); // current: not due
    const located = { location: "Office", lat: 49, lon: 10, geocodedFor: "Office" };
    const expired = await createJob(user, {
      ...located,
      commuteMinutes: 20,
      commuteCheckedAt: new Date(Date.now() - 31 * DAY),
    });
    const failed = await createJob(user, { ...located, commuteCheckedAt: new Date(Date.now() - 2 * DAY) });
    await createJob(user, { ...located, commuteCheckedAt: new Date(Date.now() - DAY / 2) }); // failed today
    await createJob(user, { ...located, geocodedFor: "Elsewhere" }); // position not current
    await createJob(user, { location: "Office", geocodedFor: "Office" }); // not found on the map
    const lonely = await createUser();
    await createJob(lonely, located); // no home
    const never = await Promise.all(Array.from({ length: 9 }, () => createJob(user, located)));
    expect(await commutesDue()).toBe(10);
    const keys = await queued(commuteTask);
    // Never checked first, then the oldest check.
    expect(keys).toEqual([...never.map((job) => `commute:${job.id}`), `commute:${expired.id}`].sort());
    await drain(commuteTask);
    expect(await commutesDue()).toBe(1);
    expect(await queued(commuteTask)).toEqual([`commute:${failed.id}`]);
    delete process.env.ORS_API_KEY;
    expect(await commutesDue()).toBe(0);
    expect(commuteRecheckTask.cron).toBe("*/5 * * * *");
  });
});

// --- What the page says ----------------------------------------------------------------------------------------------

describe("the estimate messages", () => {
  const job = {
    company: "Acme",
    location: "Berlin",
    lat: 52.5,
    lon: 13.4,
    geocodedFor: "Acme, Berlin",
    commuteOrigin: "",
    commuteDestination: "",
    commuteMinutes: null,
    commuteCheckedAt: null,
    commuteError: "",
  };
  const at = { address: "Bonn", lat: 50.7, lon: 7.1, geocodedFor: "Bonn" };

  it("names what is missing", () => {
    expect(estimateState(job, at, false)).toBe("off");
    expect(estimateState(job, { ...at, address: "" }, true)).toBe("needs_address");
    expect(estimateState({ ...job, location: "" }, at, true)).toBe("needs_location");
    expect(estimateState(job, at, true)).toBe("pending");
    // A failure counts only for today's route.
    const failed = {
      ...job,
      commuteError: "Fahrzeit aktuell nicht verfügbar",
      commuteCheckedAt: new Date(),
      commuteOrigin: '["Bonn", 50.7, 7.1]',
      commuteDestination: '["Acme, Berlin", 52.5, 13.4]',
    };
    expect(estimateState(failed, at, true)).toBe("failed");
    expect(estimateState(failed, { ...at, lat: 50.8 }, true)).toBe("pending");
    expect(estimateState({ ...failed, commuteMinutes: 300, commuteError: "" }, at, false)).toBe("current");
  });

  it("share the home's position and cache key with the suggestions (old suggestion_commute home, origin_key)", () => {
    expect(homePosition(at)).toEqual([50.7, 7.1]);
    expect(originKey(at)).toBe('["Bonn", 50.7, 7.1]');
    expect(originKey({ ...at, lat: 50, lon: 7 })).toBe('["Bonn", 50.0, 7.0]');
    expect(homePosition({ ...at, geocodedFor: "Köln" })).toBeNull();
    expect(originKey({ ...at, address: "", geocodedFor: "" })).toBeNull();
  });

  it("reach the job page", async () => {
    const user = await createUser();
    const located = await createJob(user, { company: "Acme", location: "Berlin" });
    expect((await jobPage(ctxFor(user), located.id)).commute.estimate).toBe("needs_address");
    delete process.env.ORS_API_KEY;
    expect((await jobPage(ctxFor(user), located.id)).commute.estimate).toBe("off");
    expect(env.orsApiKey).toBe("");
  });
});

// --- Live updates ----------------------------------------------------------------------------------------------------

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

  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

  it("tell the owner when a position or a travel time was stored", async () => {
    places = () => json([{ lat: "49", lon: "10" }]);
    const user = await createUser();
    await home(user, { city: "Home", lat: 48, lon: 9, geocodedFor: "Home" });
    const job = await createJob(user, { location: "Office" });
    await db.insert(jobAnalysis).values({ jobId: job.id, status: "ready" });
    received = [];
    await geocodeJob(job.id);
    await drain(commuteTask);
    await settle();
    const event = JSON.stringify({ userId: user.id, topic: "job", id: job.id });
    expect(received).toEqual([event, event]);
    received = [];
    await estimateCommute(job.id); // nothing due: nothing said
    await settle();
    expect(received).toEqual([]);
  });
});
