// Entdecken's two clicks on a suggestion that run in the worker: "Auf einen Blick" (fetch the ad, AI summary) and
// the driving time. The ad comes from a local server, the
// job database and openrouteservice are fakes behind their clients' `fetch`, the AI is the fake model.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { eq, isNull } from "drizzle-orm";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { encryptSecret } from "../src/lib/server/ai/crypto.ts";
import { removeFakeModel, useFakeModel, type FakeModel } from "../src/lib/server/ai/fake.ts";
import * as t from "../src/lib/server/db/schema/index.ts";
import { env } from "../src/lib/server/env.ts";
import { estimateCommute } from "../src/lib/server/features/finder/commute.ts";
import { GLANCE_PENDING_MS, GONE_NOTICE, markGlancePending } from "../src/lib/server/features/finder/glance.ts";
import { glanceTask, suggestionCommuteTask } from "../src/lib/server/features/finder/tasks.ts";
import { homeAddress } from "../src/lib/server/features/jobs/commute.ts";
import { fetchSettings } from "../src/lib/server/features/jobs/tasks.ts";
import { jobdataClient } from "../src/lib/server/integrations/jobdata.ts";
import { pacing } from "../src/lib/server/integrations/pacing.ts";
import { routingClient } from "../src/lib/server/integrations/routing.ts";
import { CHANNEL } from "../src/lib/server/live/notify.ts";
import { drain, stopBoss } from "../src/lib/server/queue/boss.ts";
import { actions, load } from "../src/routes/(app)/entdecken/+page.server.ts";
import { createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

type User = Awaited<ReturnType<typeof createUser>>;
const DAY = 86_400_000;
const ENV = {
  JOBDATA_URL: "https://data.example",
  PUBLIC_SITE_URL: "https://data.example",
  JOBDATA_API_KEY: "jobs_test",
  ORS_API_KEY: "ors_test",
  SHARED_LLM_FREE_TOKENS: "100000",
};
const saved = Object.fromEntries(Object.keys(ENV).map((name) => [name, process.env[name]]));
const realJobdata = jobdataClient.fetch;
const realRouting = routingClient.fetch;
let fake: FakeModel;

// --- The ad's website, the job database, openrouteservice ----------------------------------------------------------

let server: http.Server;
let pages: Record<string, () => [number, string]> = {};
let details: (id: string) => Response | Promise<Response>;
let detailCalls: string[] = [];
let routes: { coordinates: number[][] }[] = [];
let route: () => Response;

const AD = `<html><head><title>Data Scientist</title></head><body><main><p>Deine Aufgaben: Modelle in Python bauen.
Reisebereitschaft von 30 %. Kenntnisse in SQL.</p></main></body></html>`;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const page = pages[new URL(req.url ?? "/", "http://x").pathname];
    if (!page) return res.writeHead(404).end();
    const [status, body] = page();
    res.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  pacing.delayMs = 0;
});

beforeEach(async () => {
  Object.assign(process.env, ENV);
  fake = useFakeModel();
  fetchSettings.options = {
    port: (server.address() as AddressInfo).port,
    resolve: async () => ["127.0.0.1"],
    isAllowed: () => true,
  };
  pages = {};
  detailCalls = [];
  details = () => Response.json({ locations: [] });
  jobdataClient.fetch = async (input) => {
    const id = decodeURIComponent(String(input).split("/api/v1/jobs/")[1] ?? "");
    detailCalls.push(id);
    return details(id);
  };
  routes = [];
  route = () => Response.json({ routes: [{ summary: { duration: 2040 } }] });
  routingClient.fetch = async (_input, init) => {
    routes.push(JSON.parse(String(init?.body)) as { coordinates: number[][] });
    return route();
  };
  await sharedModel();
});

afterEach(async () => {
  await drain(glanceTask, suggestionCommuteTask);
  removeFakeModel();
  jobdataClient.fetch = realJobdata;
  routingClient.fetch = realRouting;
  fetchSettings.options = {};
  for (const [name, value] of Object.entries(saved))
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
});

afterAll(async () => {
  pacing.delayMs = 1100;
  await stopBoss({ graceful: false });
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

// --- Helpers -------------------------------------------------------------------------------------------------------

async function sharedModel() {
  const values = { provider: "mistral", model: "shared", apiKey: encryptSecret("k") };
  const updated = await db.update(t.llmSettings).set(values).where(isNull(t.llmSettings.userId)).returning();
  if (!updated.length) await db.insert(t.llmSettings).values(values);
}

async function finderUser(profile: Partial<typeof t.profiles.$inferInsert> = {}) {
  const user = await createUser();
  await db.insert(t.profiles).values({ userId: user.id, ...profile });
  return user;
}

let made = 0;
async function suggestion(user: User, fields: Partial<typeof t.suggestions.$inferInsert> = {}) {
  made += 1;
  const [row] = await db
    .insert(t.suggestions)
    .values({
      ownerId: user.id,
      jobdataId: `00000000-0000-0000-0000-${String(made).padStart(12, "0")}`,
      title: `Job ${made}`,
      company: "ACME",
      url: `http://jobs.example/stelle/${made}`,
      snippet: "Kurz.",
      ...fields,
    })
    .returning();
  return row!;
}

/** The profile's home in Tübingen, on the map. */
async function geocodeHome(user: User, street = "") {
  const home = { street, postalCode: "72070", city: "Tübingen", country: "" };
  await db
    .update(t.profiles)
    .set({ ...home, lat: 48.52, lon: 9.05, geocodedFor: homeAddress(home) })
    .where(eq(t.profiles.userId, user.id));
}

function event(user: User, name: string, fields: Record<string, string>) {
  const url = new URL(`http://app.test/entdecken?/${name}`);
  return {
    request: new Request(url, { method: "POST", body: new URLSearchParams(fields) }),
    url,
    locals: { user: ctxFor(user).user, session: null },
  } as never;
}

// oxlint-disable-next-line typescript/no-explicit-any -- each action answers its own shape
type Answer = any;
async function post(user: User, name: "glance" | "commute", fields: Record<string, string>): Promise<Answer> {
  return actions[name](event(user, name, fields));
}
const errorsOf = (answer: Answer) => (answer as { data: { errors: Record<string, string[]> } }).data.errors;

async function page(user: User) {
  const url = new URL("http://app.test/entdecken");
  const data = await load({ url, locals: { user: ctxFor(user).user }, depends: () => {} } as never);
  return data.content;
}
const shown = async (user: User, id: number) => (await page(user)).suggestions.find((s) => s.id === id);

const digest = (fields: Record<string, unknown> = {}) => ({
  role: "Du baust Modelle.",
  key_passages: ["Reisebereitschaft von 30 %", "erfunden"],
  boilerplate: [],
  terms: [],
  ...fields,
});

// --- Auf einen Blick -----------------------------------------------------------------------------------------------

describe("Auf einen Blick", () => {
  it("fetches the ad on click and summarises it in the worker; only passages from the ad stay", async () => {
    const user = await finderUser({ skills: ["Python"] });
    const s = await suggestion(user);
    pages[`/stelle/${made}`] = () => [200, AD];
    let row = await shown(user, s.id);
    expect([row!.glance, row!.glancePending, row!.glanceError]).toEqual([null, false, ""]);

    expect(await post(user, "glance", { id: String(s.id) })).toEqual({ op: "glance" });
    row = await shown(user, s.id);
    expect([row!.glance, row!.glancePending]).toEqual([null, true]);
    // A second click while it runs queues nothing more.
    expect(await post(user, "glance", { id: String(s.id) })).toEqual({ op: "glance" });

    fake.answer(digest());
    expect(await drain(glanceTask)).toBe(1);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.prompt).toContain(`Job: ${s.title} at ACME`);
    expect(fake.calls[0]!.prompt).toContain("Reisebereitschaft von 30 %. Kenntnisse in SQL.");
    row = await shown(user, s.id);
    expect(row!.glance).toEqual({ role: "Du baust Modelle.", points: ["Reisebereitschaft von 30 %"] });
    expect(row!.glancePending).toBe(false);
    // The skill check now reads the whole ad.
    expect([row!.check.have, row!.check.missing, row!.check.source]).toEqual([["Python"], ["SQL"], "ad"]);
    const [usage] = await db.select().from(t.aiUsage).where(eq(t.aiUsage.userId, user.id));
    expect(usage).toMatchObject({ action: "digest", automatic: false, jobId: null });

    // A summary exists: a click asks the AI no more.
    await post(user, "glance", { id: String(s.id) });
    expect(await drain(glanceTask)).toBe(0);
  });

  it("without AI: the error on the card, but the fetched ad still feeds the skill check", async () => {
    const user = await finderUser({ skills: ["Python"] });
    const s = await suggestion(user);
    pages[`/stelle/${made}`] = () => [200, AD];
    await db.delete(t.llmSettings);
    await post(user, "glance", { id: String(s.id) });
    await drain(glanceTask);
    const row = await shown(user, s.id);
    expect(row!.glance).toBeNull();
    expect(row!.glancePending).toBe(false);
    expect(row!.glanceError).toBe("Für KI-Funktionen trag unter Einstellungen deinen eigenen API-Key ein.");
    expect(row!.check.source).toBe("ad");
    // The button is offered again; the next click clears the error and runs again.
    fake.answer(digest());
    await sharedModel();
    await post(user, "glance", { id: String(s.id) });
    expect((await shown(user, s.id))!.glanceError).toBe("");
    await drain(glanceTask);
    expect((await shown(user, s.id))!.glance?.role).toBe("Du baust Modelle.");
  });

  it("an unreachable ad, an ad without text and a failing AI each end visibly, without asking the AI twice", async () => {
    const user = await finderUser();
    const broken = await suggestion(user);
    pages[`/stelle/${made}`] = () => [500, "kaputt"];
    await post(user, "glance", { id: String(broken.id) });
    const empty = await suggestion(user);
    pages[`/stelle/${made}`] = () => [200, "<html><body><main><script>x</script></main></body></html>"];
    await post(user, "glance", { id: String(empty.id) });
    const failing = await suggestion(user);
    pages[`/stelle/${made}`] = () => [200, AD];
    await post(user, "glance", { id: String(failing.id) });
    fake.fail(new Error("provider down"));
    await drain(glanceTask);
    expect(fake.calls).toHaveLength(1);
    expect((await shown(user, broken.id))!.glanceError).toBe(
      "Die Anzeige ließ sich nicht laden: Die Seite konnte nicht abgerufen werden (HTTP 500). Bitte den Text einfügen.",
    );
    // As before, a page without readable text is the fetch's failure.
    expect((await shown(user, empty.id))!.glanceError).toBe(
      "Die Anzeige ließ sich nicht laden: Die Seite enthält keinen lesbaren Anzeigentext. Bitte den Text einfügen.",
    );
    expect((await shown(user, failing.id))!.glanceError).toBe(
      "Das hat gerade nicht geklappt. Bitte versuche es erneut.",
    );
  });

  it("an ad that is gone leaves the list, not counted as discarded", async () => {
    const user = await finderUser();
    const s = await suggestion(user);
    pages[`/stelle/${made}`] = () => [404, ""];
    await post(user, "glance", { id: String(s.id) });
    await drain(glanceTask);
    expect(fake.calls).toEqual([]);
    const data = await page(user);
    expect(data.suggestions.map((x) => x.id)).not.toContain(s.id);
    expect(data.dismissedCount).toBe(0);
    expect(await db.select().from(t.suggestions).where(eq(t.suggestions.id, s.id))).toEqual([]);
    expect(GONE_NOTICE).toBe("Die Anzeige ist nicht mehr online – aus deinen Vorschlägen entfernt.");
  });

  it("only for the user's open suggestions; a stuck run counts as failed after ten minutes", async () => {
    const user = await finderUser();
    const other = await finderUser();
    const theirs = await suggestion(other);
    const dismissed = await suggestion(user, { dismissedAt: new Date() });
    for (const id of [theirs.id, dismissed.id, 0])
      expect(errorsOf(await post(user, "glance", { id: String(id) }))).toEqual({
        __all__: ["Diese Stelle ist schon erledigt."],
      });
    const s = await suggestion(user);
    const asked = new Date(Date.now() - GLANCE_PENDING_MS - 1000);
    expect(await markGlancePending(ctxFor(user), s.id, asked)).toBe(true);
    expect(await drain(glanceTask)).toBe(0);
    const row = await shown(user, s.id);
    expect([row!.glancePending, row!.glanceError]).toEqual([false, ""]);
    expect(await markGlancePending(ctxFor(user), s.id)).toBe(true);
  });

  it("tells the open page when the summary is there", async () => {
    const listener = new pg.Client(env.postgres);
    await listener.connect();
    const received: string[] = [];
    listener.on("notification", (message) => received.push(message.payload ?? ""));
    await listener.query(`listen ${CHANNEL}`);
    try {
      const user = await finderUser();
      const s = await suggestion(user);
      pages[`/stelle/${made}`] = () => [200, AD];
      await post(user, "glance", { id: String(s.id) });
      fake.answer(digest());
      await drain(glanceTask);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(received.map((payload) => JSON.parse(payload))).toContainEqual({
        userId: user.id,
        topic: "suggestions",
      });
    } finally {
      await listener.end();
    }
  });
});

// --- The driving time ----------------------------------------------------------------------------------------------

describe("the driving time to a suggestion", () => {
  it("is made on open from the workplace nearest home, cached, and made again for a moved home", async () => {
    const user = await finderUser();
    const s = await suggestion(user);
    expect((await page(user)).commuteHome).toBeNull(); // no home yet
    expect(await post(user, "commute", { id: String(s.id) })).toEqual({
      op: "commute",
      commute: { id: s.id, minutes: null, checked: false },
    });
    expect(await drain(suggestionCommuteTask)).toBe(0);

    await geocodeHome(user);
    details = () => Response.json({ locations: [{ lat: 52.5, lon: 13.4 }, { lat: 48.78, lon: 9.18 }, { lat: "x" }] });
    expect((await post(user, "commute", { id: String(s.id) })).commute).toEqual({
      id: s.id,
      minutes: null,
      checked: false,
    });
    expect(await drain(suggestionCommuteTask)).toBe(1);
    expect(detailCalls).toEqual([s.jobdataId]);
    expect(routes[0]!.coordinates).toEqual([
      [9.05, 48.52],
      [9.18, 48.78],
    ]);
    const data = await page(user);
    expect(data.commuteHome).toBe("Tübingen");
    expect(data.suggestions[0]).toMatchObject({ commute: 34, commuteChecked: true });
    const [stored] = await db.select().from(t.suggestions).where(eq(t.suggestions.id, s.id));
    expect([stored!.lat, stored!.lon, stored!.commuteFrom]).toEqual([48.78, 9.18, '["72070 Tübingen", 48.52, 9.05]']);

    // Cached: answered at once, nothing queued, no second route.
    expect((await post(user, "commute", { id: String(s.id) })).commute).toEqual({
      id: s.id,
      minutes: 34,
      checked: true,
    });
    expect(await drain(suggestionCommuteTask)).toBe(0);
    expect(routes).toHaveLength(1);

    // A home that moved (and was found on the map): stale, estimated again from the remembered workplace.
    await geocodeHome(user, "Neue Str. 1");
    expect((await shown(user, s.id))!.commuteChecked).toBe(false);
    route = () => Response.json({ routes: [{ summary: { duration: 600 } }] });
    await post(user, "commute", { id: String(s.id) });
    await drain(suggestionCommuteTask);
    expect(detailCalls).toHaveLength(1);
    expect((await shown(user, s.id))!).toMatchObject({ commute: 10, commuteChecked: true });
  });

  it("needs openrouteservice and a current home; a stale geocode means no estimate", async () => {
    const user = await finderUser();
    const s = await suggestion(user);
    await geocodeHome(user);
    delete process.env.ORS_API_KEY;
    expect((await page(user)).commuteHome).toBeNull();
    await post(user, "commute", { id: String(s.id) });
    expect(await drain(suggestionCommuteTask)).toBe(0);
    process.env.ORS_API_KEY = "ors_test";
    // The address changed but is not on the map yet.
    await db.update(t.profiles).set({ street: "Neue Str. 1" }).where(eq(t.profiles.userId, user.id));
    expect((await page(user)).commuteHome).toBeNull();
    expect(await estimateCommute(s.id)).toBe("skipped");
    // Without a city the card says "zu Hause".
    await geocodeHome(user);
    const home = { street: "", postalCode: "72070", city: "", country: "" };
    await db
      .update(t.profiles)
      .set({ ...home, geocodedFor: homeAddress(home) })
      .where(eq(t.profiles.userId, user.id));
    expect((await page(user)).commuteHome).toBe("zu Hause");
  });

  it("a closed ad is remembered as no estimate and asked again after a day", async () => {
    const user = await finderUser();
    await geocodeHome(user);
    const s = await suggestion(user);
    details = () => new Response("{}", { status: 404 });
    await post(user, "commute", { id: String(s.id) });
    await drain(suggestionCommuteTask);
    expect(routes).toEqual([]);
    expect((await post(user, "commute", { id: String(s.id) })).commute).toEqual({
      id: s.id,
      minutes: null,
      checked: true,
    });
    await db
      .update(t.suggestions)
      .set({ commuteCheckedAt: new Date(Date.now() - 2 * DAY) })
      .where(eq(t.suggestions.id, s.id));
    expect((await shown(user, s.id))!.commuteChecked).toBe(false);
  });

  it("a failed route counts as no estimate for a day; an unreachable job database stores nothing", async () => {
    const user = await finderUser();
    await geocodeHome(user);
    const s = await suggestion(user);
    details = () => Response.json({ locations: [{ lat: 48.78, lon: 9.18 }] });
    route = () => new Response("nope", { status: 500 });
    await post(user, "commute", { id: String(s.id) });
    await drain(suggestionCommuteTask);
    expect((await shown(user, s.id))!).toMatchObject({ commute: null, commuteChecked: true });
    await db
      .update(t.suggestions)
      .set({ commuteCheckedAt: new Date(Date.now() - DAY - 1000) })
      .where(eq(t.suggestions.id, s.id));
    expect((await shown(user, s.id))!.commuteChecked).toBe(false);

    const other = await suggestion(user);
    details = () => Promise.reject(new Error("unreachable"));
    expect(await estimateCommute(other.id)).toBe("busy");
    const [row] = await db.select().from(t.suggestions).where(eq(t.suggestions.id, other.id));
    expect([row!.commuteCheckedAt, row!.commuteFrom, row!.lat]).toEqual([null, "", null]);
    // The next open tries again.
    details = () => Response.json({ locations: [{ lat: 48.78, lon: 9.18 }] });
    route = () => Response.json({ routes: [{ summary: { duration: 2040 } }] });
    await post(user, "commute", { id: String(other.id) });
    expect(await drain(suggestionCommuteTask)).toBe(1);
    expect((await shown(user, other.id))!).toMatchObject({ commute: 34, commuteChecked: true });
  });

  it("answers for the user's own suggestions only, dismissed ones included", async () => {
    const user = await finderUser();
    const other = await finderUser();
    const theirs = await suggestion(other);
    expect(errorsOf(await post(user, "commute", { id: String(theirs.id) }))).toEqual({
      __all__: ["Diese Stelle gibt es nicht mehr."],
    });
    const dismissed = await suggestion(user, { dismissedAt: new Date() });
    expect((await post(user, "commute", { id: String(dismissed.id) })).commute).toEqual({
      id: dismissed.id,
      minutes: null,
      checked: false,
    });
  });
});
