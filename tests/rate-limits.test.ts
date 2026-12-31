// Rate limits and response headers. The 429 answers, slots and saturation are recorded in
// tests/fixtures/rate-limits.json. Requests go through hooks.server.ts; the API, agent and MCP routes are the real
// modules, pages a stand-in (the limit answers before any page runs).
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/hooks.server.ts";
import * as t from "../src/lib/server/db/schema/index.ts";
import { setPassword } from "../src/lib/server/features/accounts/credentials.ts";
import { signIn } from "../src/lib/server/features/accounts/signin.ts";
import { hashTokenKey } from "../src/lib/server/features/accounts/tokens.ts";
import { MAX_RENDERS, MAX_WAITING, RenderError, renderPdf } from "../src/lib/server/features/documents/typst.ts";
import { COMMUTE_PER_USER, estimateCommute } from "../src/lib/server/features/finder/commute.ts";
import { cleanIdempotencyKeys, cleanRateLimits } from "../src/lib/server/features/housekeeping/tasks.ts";
import { homeAddress } from "../src/lib/server/features/jobs/commute.ts";
import {
  deleteExpiredRateLimits,
  overLimit,
  rateLimitClock,
  rateLimitSlot,
  TOO_MANY_REQUESTS,
} from "../src/lib/server/http/rate-limit.ts";
import { deleteOldIdempotencyKeys, IDEMPOTENCY_KEEP_DAYS } from "../src/lib/server/idempotency.ts";
import { jobdataClient } from "../src/lib/server/integrations/jobdata.ts";
import { pacing } from "../src/lib/server/integrations/pacing.ts";
import { routingClient } from "../src/lib/server/integrations/routing.ts";
import { MAX_STREAMS_PER_USER, subscribe } from "../src/lib/server/live/hub.ts";
import { stopBoss } from "../src/lib/server/queue/boss.ts";
import recorded from "./fixtures/rate-limits.json" with { type: "json" };
import { createUser, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

type Recorded = { name: string; status: number; headers: Record<string, string>; body: string };
const cases = recorded.cases as unknown as Recorded[];
const old = (name: string) => cases.find((c) => c.name === name)!;

const NOW = recorded.now * 1000;
const ENV = ["RATELIMIT_ENABLED", "APP_HTTPS", "AGENT_SECRET", "ORS_API_KEY", "JOBDATA_URL", "JOBDATA_API_KEY"];
const saved = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));
const realNow = rateLimitClock.now;
const realJobdata = jobdataClient.fetch;
const realRouting = routingClient.fetch;

beforeEach(() => {
  rateLimitClock.now = () => NOW;
  delete process.env.RATELIMIT_ENABLED;
  delete process.env.APP_HTTPS;
  process.env.AGENT_SECRET = "agent-secret";
});

afterEach(() => {
  rateLimitClock.now = realNow;
  jobdataClient.fetch = realJobdata;
  routingClient.fetch = realRouting;
  for (const [name, value] of Object.entries(saved))
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
});

afterAll(async () => {
  await stopBoss({ graceful: false });
});

type Module = Record<string, unknown>;
const load = (path: string) => () => import(/* @vite-ignore */ `../src/routes/${path}/+server.ts`) as Promise<Module>;
const ROUTES: [string, () => Promise<Module>][] = [
  ["/api/v1/jobs", load("api/v1/jobs")],
  ["/api/jobs", load("api/jobs")],
  ["/api/v1/agent/hits", load("api/v1/agent/hits")],
  ["/api/agent/hits", load("api/agent/hits")],
  ["/api/v1/agent/context", load("api/v1/agent/context")],
  ["/api/agent/context", load("api/agent/context")],
  ["/mcp", load("mcp")],
  ["/events", load("events")],
];

interface Call {
  ip?: string;
  headers?: Record<string, string>;
  body?: string;
  /** The page's stand-in answer (default: an HTML page). */
  page?: () => Response;
}

/** One request through hooks.server.ts, from `ip`. */
async function call(method: string, path: string, init: Call = {}): Promise<Response> {
  const url = new URL(path, "https://app.example.com");
  const headers = new Headers(init.headers);
  // A same-origin browser (the cross-site form check refuses a write without an origin).
  if (method !== "GET" && !headers.has("origin")) headers.set("origin", url.origin);
  const request = new Request(url, { method, headers, body: init.body });
  const event = {
    request,
    url,
    params: {},
    locals: {} as App.Locals,
    route: { id: null },
    getClientAddress: () => init.ip ?? "10.0.0.1",
  };
  return handle({
    event: event as never,
    resolve: async (resolved) => {
      const found = ROUTES.find(([route]) => route === url.pathname);
      if (!found) {
        const page = init.page?.();
        return page ?? new Response("<p>Seite</p>", { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      const mod = await found[1]();
      const handler = (mod[method] ?? mod.fallback) as (e: unknown) => Promise<Response>;
      return handler(resolved);
    },
  });
}

/** `count` calls in a row; the status codes. */
async function flood(count: number, send: () => Promise<Response>): Promise<number[]> {
  const codes: number[] = [];
  for (let i = 0; i < count; i++) codes.push((await send()).status);
  return codes;
}

const COMPARED = [
  "Content-Type",
  "Retry-After",
  "Vary",
  "X-Frame-Options",
  "X-Content-Type-Options",
  "Referrer-Policy",
  "Cross-Origin-Opener-Policy",
  "Deprecation",
  "Link",
  "Access-Control-Allow-Origin",
  "Access-Control-Allow-Headers",
  "Access-Control-Allow-Methods",
];

/** Status, the compared headers (both ways) and the body, as the old app answered. */
async function expectOld(response: Response, name: string, { body = true, ignore = [] as string[] } = {}) {
  const want = old(name);
  const headers = (source: Record<string, string | null>) =>
    Object.fromEntries(
      COMPARED.filter((h) => !ignore.includes(h) && source[h] !== undefined && source[h] !== null).map((h) => [
        h,
        source[h],
      ]),
    );
  const got = Object.fromEntries(COMPARED.map((h) => [h, response.headers.get(h)]));
  const text = await response.text();
  expect({ status: response.status, headers: headers(got), ...(body ? { body: text } : {}) }, name).toEqual({
    status: want.status,
    headers: headers(want.headers),
    ...(body ? { body: want.body } : {}),
  });
}

async function counter(key: string, seconds: number): Promise<number | null> {
  const { slot } = rateLimitSlot(key, seconds);
  const [row] = await db.select().from(t.rateLimitCounters).where(eq(t.rateLimitCounters.key, slot));
  return row?.hits ?? null;
}

async function tokenFor(user: { id: number }, key: string) {
  await db
    .insert(t.apiTokens)
    .values({ userId: user.id, name: "Test", keyHash: hashTokenKey(key), hint: key.slice(-4) });
}

async function sessionCookie(email: string): Promise<string> {
  const user = await createUser({ email });
  await setPassword(db, user.id, "Sommer-Regen-42");
  const result = await signIn(
    db,
    { username: email, password: "Sommer-Regen-42", next: "" },
    { headers: new Headers(), origin: "https://app.example.com" },
  );
  return result.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

describe("the counter", () => {
  it("cuts the same slots and expiry as the old app", () => {
    for (const { key, period, slot, expires_at } of recorded.slots) {
      const got = rateLimitSlot(key, period, NOW);
      expect(got.slot, key).toBe(slot);
      expect(got.expiresAt.getTime(), key).toBe(Date.parse(expires_at));
    }
  });

  it("counts and saturates at limit + 1 as recorded", async () => {
    for (const [index, { limit, steps }] of recorded.saturation.entries()) {
      const key = `sat:${limit}:${index}`;
      for (const { amount, over, hits } of steps) {
        expect(await overLimit(key, limit, 60, { amount })).toBe(over);
        expect(await counter(key, 60)).toBe(hits);
      }
    }
  });

  it("loses no hit under concurrent requests", async () => {
    const answers = await Promise.all(Array.from({ length: 8 }, () => overLimit("parallel", 3, 60)));
    expect(answers.filter((over) => !over)).toHaveLength(3);
    expect(answers.filter(Boolean)).toHaveLength(5);
    expect(await counter("parallel", 60)).toBe(4);
  });

  it("starts each window afresh and keeps keys apart", async () => {
    expect(await overLimit("a", 1, 60)).toBe(false);
    expect(await overLimit("a", 1, 60)).toBe(true);
    expect(await overLimit("b", 1, 60)).toBe(false);
    expect(await overLimit("a", 1, 3600)).toBe(false); // another period is another counter
    rateLimitClock.now = () => NOW + 60_000;
    expect(await overLimit("a", 1, 60)).toBe(false);
  });

  it("is off with RATELIMIT_ENABLED=0", async () => {
    process.env.RATELIMIT_ENABLED = "0";
    for (let i = 0; i < 3; i++) expect(await overLimit("off", 1, 60)).toBe(false);
    expect(await db.select().from(t.rateLimitCounters)).toEqual([]);
    expect((await flood(12, () => call("POST", "/login"))).includes(429)).toBe(false);
  });
});

describe("cleanup schedules", () => {
  it("deletes counters whose window ended", async () => {
    await overLimit("old", 5, 60);
    rateLimitClock.now = () => NOW + 3_600_000;
    await overLimit("new", 5, 60);
    // The old window ended at the minute plus 5 seconds.
    const { expiresAt } = rateLimitSlot("old", 60, NOW);
    expect(await deleteExpiredRateLimits(db, new Date(expiresAt.getTime() - 1))).toBe(0);
    expect(await deleteExpiredRateLimits(db, new Date(NOW + 3_600_000))).toBe(1);
    expect(await counter("new", 60)).toBe(1);
    expect(cleanRateLimits.cron).toBe("*/10 * * * *");
    rateLimitClock.now = () => NOW + 7_200_000;
    await cleanRateLimits.handler({}, {} as never);
    expect(await db.select().from(t.rateLimitCounters)).toEqual([]);
  });

  it("deletes idempotency keys older than seven days", async () => {
    const user = await createUser();
    const now = new Date();
    const day = 86_400_000;
    const key = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    await db.insert(t.idempotencyKeys).values(
      [8, 7.001, 6.999, 1].map((days, n) => ({
        userId: user.id,
        key: key(n),
        operation: "notes.add",
        fingerprint: "x".repeat(64),
        createdAt: new Date(now.getTime() - days * day),
      })),
    );
    expect(IDEMPOTENCY_KEEP_DAYS).toBe(7);
    expect(await deleteOldIdempotencyKeys(db, now)).toBe(2);
    const left = await db.select({ key: t.idempotencyKeys.key }).from(t.idempotencyKeys);
    expect(left.map((row) => row.key).sort()).toEqual([key(2), key(3)]);
    expect(cleanIdempotencyKeys.cron).toBe("45 3 * * *");
    await cleanIdempotencyKeys.handler({}, {} as never); // the real clock: both are younger than a week
    expect(await db.select().from(t.idempotencyKeys)).toHaveLength(2);
  });
});

describe("sign-in, sign-up and feedback per IP", () => {
  it("allows 10 sign-in attempts a minute per IP, then answers the old 429", async () => {
    const codes = await flood(10, () => call("POST", "/login?next=/", { ip: "10.0.0.1" }));
    expect(codes).toEqual(Array(10).fill(200));
    // The discovery Link header goes on every answer of /login.
    await expectOld(await call("POST", "/login", { ip: "10.0.0.1" }), "login 11th", { ignore: ["Link"] });
    expect((await call("POST", "/login", { ip: "10.0.0.2" })).status).toBe(200); // another IP is unaffected
    expect((await call("GET", "/login", { ip: "10.0.0.1" })).status).toBe(200); // only attempts are limited
    // Without the proxy setting a client cannot dodge the limit with its own X-Real-IP.
    const dodge = await call("POST", "/login", { ip: "10.0.0.1", headers: { "x-real-ip": "1.2.3.4" } });
    expect(dodge.status).toBe(429);
    // The next minute starts afresh.
    rateLimitClock.now = () => NOW + 60_000;
    expect((await call("POST", "/login", { ip: "10.0.0.1" })).status).toBe(200);
  });

  it("behind the proxy limits each visitor (X-Real-IP), not the proxy's address", async () => {
    process.env.APP_HTTPS = "1";
    const post = (visitor: string) => call("POST", "/login", { ip: "172.18.0.1", headers: { "x-real-ip": visitor } });
    await flood(10, () => post("1.1.1.1"));
    expect((await post("1.1.1.1")).status).toBe(429);
    expect((await post("2.2.2.2")).status).toBe(200);
  });

  it("allows 5 registrations an hour per IP", async () => {
    expect(await flood(5, () => call("POST", "/register", { ip: "10.0.0.3" }))).toEqual(Array(5).fill(200));
    await expectOld(await call("POST", "/register", { ip: "10.0.0.3" }), "register 6th");
    rateLimitClock.now = () => NOW + 3_600_000;
    expect((await call("POST", "/register", { ip: "10.0.0.3" })).status).toBe(200);
  });

  it("allows 5 reset requests, 10 new passwords and 5 confirmation mails an hour per IP (new)", async () => {
    for (const [path, limit] of [
      ["/forgot-password", 5],
      ["/reset-password/abcdefghijklmnopqrstuvwx", 10],
      ["/verify-email", 5],
    ] as const) {
      expect(await flood(limit, () => call("POST", path, { ip: "10.0.0.4" })), path).toEqual(Array(limit).fill(200));
      const over = await call("POST", path, { ip: "10.0.0.4" });
      expect(over.status, path).toBe(429);
      expect(over.headers.get("retry-after")).toBe("3600");
      expect(await over.text()).toBe(TOO_MANY_REQUESTS);
      expect((await call("POST", path, { ip: "10.0.0.40" })).status, path).toBe(200); // another IP
      expect((await call("GET", path, { ip: "10.0.0.4" })).status, path).toBe(200); // opening a page or link is free
    }
    // Every reset link counts against the same limit.
    expect((await call("POST", "/reset-password/anderer-link-0123456789", { ip: "10.0.0.4" })).status).toBe(429);
    rateLimitClock.now = () => NOW + 3_600_000;
    expect((await call("POST", "/forgot-password", { ip: "10.0.0.4" })).status).toBe(200);
  });

  it("allows 10 feedback messages an hour per IP", async () => {
    const cookie = await sessionCookie("fb@example.com");
    expect(await flood(10, () => call("POST", "/feedback?seite=/", { ip: "10.0.0.5", headers: { cookie } }))).toEqual(
      Array(10).fill(200),
    );
    await expectOld(await call("POST", "/feedback", { ip: "10.0.0.5", headers: { cookie } }), "feedback 11th");
  });

  it("answers a form sent in the background as an action error the form shows", async () => {
    await flood(10, () => call("POST", "/login", { ip: "10.0.0.9" }));
    const response = await call("POST", "/login", {
      ip: "10.0.0.9",
      headers: { accept: "application/json", "x-sveltekit-action": "true" },
    });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    // What $app/forms' deserialize reads; enhance then sets result.status = 429 (AuthForm: "Zu viele Anfragen …").
    expect(JSON.parse(await response.text())).toEqual({ type: "error", error: { message: TOO_MANY_REQUESTS } });
  });
});

describe("every other write: 60 a minute per user, else per IP", () => {
  it("limits a signed-in user wherever they write from; reading still works", async () => {
    const cookie = await sessionCookie("ada@example.com");
    const write = (ip: string) => call("POST", "/notizen?/add", { ip, headers: { cookie } });
    expect(await flood(60, () => write("10.0.1.1"))).toEqual(Array(60).fill(200));
    await expectOld(await write("10.0.1.1"), "session write 61st");
    await expectOld(await write("10.0.1.99"), "session write from another IP, same user");
    expect((await call("GET", "/notizen", { ip: "10.0.1.1", headers: { cookie } })).status).toBe(200);
    // Someone signed out on the same IP has their own counter.
    expect((await call("POST", "/logout", { ip: "10.0.1.1" })).status).not.toBe(429);
  });

  it("counts token API writes per IP (the limit runs before the API's authentication), old paths included", async () => {
    const ada = await createUser({ email: "ada@example.org" });
    await tokenFor(ada, "tok-ada");
    const token = { authorization: "Token tok-ada", "content-type": "application/json" };
    const body = JSON.stringify({ mode: "x" });
    const codes = await flood(60, () => call("POST", "/api/v1/jobs", { ip: "10.0.2.1", headers: token, body }));
    expect(codes).toEqual(Array(60).fill(400));
    await expectOld(await call("POST", "/api/v1/jobs", { ip: "10.0.2.1", headers: token, body }), "token write 61st");
    await expectOld(
      await call("POST", "/api/jobs", { ip: "10.0.2.1", headers: token, body }),
      "token write on the legacy path, same IP",
    );
    await expectOld(
      await call("POST", "/api/v1/jobs", {
        ip: "10.0.2.1",
        headers: { ...token, origin: "moz-extension://abc" },
        body,
      }),
      "token write from the extension, same IP",
    );
    expect((await call("GET", "/api/v1/jobs", { ip: "10.0.2.1", headers: token })).status).toBe(200);

    // The job agent's callbacks and MCP are not counted here.
    const agent = { authorization: "Bearer agent-secret", "content-type": "application/json" };
    const hits = JSON.stringify({ owner: String(ada.id), watch_id: 1, hits: [] });
    await expectOld(
      await call("POST", "/api/v1/agent/hits", { ip: "10.0.2.1", headers: agent, body: hits }),
      "agent hits are not limited, same IP",
    );
    await expectOld(
      await call("POST", "/api/agent/hits", { ip: "10.0.2.1", headers: agent, body: hits }),
      "agent hits legacy, same IP",
    );
    const ping = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });
    const mcp = await call("POST", "/mcp", {
      ip: "10.0.2.1",
      headers: {
        authorization: "Bearer tok-ada",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: ping,
    });
    expect(mcp.status).toBe(200);
    expect(mcp.headers.get("referrer-policy")).toBe("no-referrer"); // the route's own, not replaced
    expect(await counter("mcp:" + ada.id, 60)).toBe(1); // MCP counts per user itself
  });
});

describe("headers", () => {
  it("marks the old /api/agent/ paths deprecated with their successor", async () => {
    const ada = await createUser({ email: "ada@example.org" });
    const headers = { authorization: "Bearer agent-secret" };
    // Without ai_matching the body differs from the recorded one; the headers are the point here.
    await expectOld(await call("GET", `/api/agent/context?owner=${ada.id}`, { headers }), "agent context legacy", {
      body: false,
    });
    await expectOld(await call("GET", `/api/v1/agent/context?owner=${ada.id}`, { headers }), "agent context v1", {
      body: false,
    });
    const head = await call("HEAD", `/api/agent/context?owner=${ada.id}`, { headers });
    expect(head.headers.get("deprecation")).toBe("true");
    const wrong = await call("PUT", "/api/agent/hits", { headers });
    expect([wrong.status, wrong.headers.get("link")]).toEqual([405, '</api/v1/agent/hits>; rel="successor-version"']);
  });

  it("sends the old security headers on every page, keeping what a route set", async () => {
    const page = await call("GET", "/start");
    expect(
      Object.fromEntries(
        ["x-frame-options", "x-content-type-options", "referrer-policy", "cross-origin-opener-policy"].map((h) => [
          h,
          page.headers.get(h),
        ]),
      ),
    ).toEqual({
      "x-frame-options": "DENY",
      "x-content-type-options": "nosniff",
      "referrer-policy": "same-origin",
      "cross-origin-opener-policy": "same-origin",
    });
    const own = await call("GET", "/kalender/x.ics", {
      page: () => new Response("", { headers: { "referrer-policy": "no-referrer", "content-type": "text/calendar" } }),
    });
    expect(own.headers.get("referrer-policy")).toBe("no-referrer");
    expect(own.headers.get("x-frame-options")).toBe("DENY");
  });

  it("answers the extension's preflight without them, as before", async () => {
    const preflight = await call("OPTIONS", "/api/v1/jobs", { headers: { origin: "moz-extension://abc" } });
    expect(preflight.headers.get("access-control-allow-origin")).toBe("moz-extension://abc");
    expect(preflight.headers.get("x-frame-options")).toBeNull();
  });
});

describe("the finder's travel times", () => {
  let jobdataCalls = 0;
  let routeCalls = 0;

  async function setup() {
    process.env.ORS_API_KEY = "ors_test";
    process.env.JOBDATA_URL = "https://data.example";
    process.env.JOBDATA_API_KEY = "jobs_test";
    pacing.delayMs = 0;
    jobdataCalls = routeCalls = 0;
    jobdataClient.fetch = async () => {
      jobdataCalls += 1;
      return Response.json({ locations: [{ lat: 48.78, lon: 9.18 }] });
    };
    routingClient.fetch = async () => {
      routeCalls += 1;
      return Response.json({ routes: [{ summary: { duration: 2040 } }] });
    };
    const user = await createUser();
    const home = { street: "", postalCode: "72070", city: "Tübingen", country: "" };
    await db
      .insert(t.profiles)
      .values({ userId: user.id, ...home, lat: 48.52, lon: 9.05, geocodedFor: homeAddress(home) });
    const add = async (n: number) => {
      const [row] = await db
        .insert(t.suggestions)
        .values({
          ownerId: user.id,
          jobdataId: `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`,
          title: `Job ${n}`,
          company: "ACME",
          url: `http://jobs.example/stelle/${n}`,
          snippet: "Kurz.",
        })
        .returning();
      return row!;
    };
    return { user, add };
  }

  afterAll(() => {
    pacing.delayMs = 1100;
  });

  it("40 estimates per user an hour; over it nothing is called or stored", async () => {
    const { user, add } = await setup();
    for (let i = 0; i < COMMUTE_PER_USER.limit - 1; i++) await overLimit(`commute:${user.id}`, 40, 3600);
    expect(await estimateCommute((await add(1)).id)).toBe("estimated");
    const over = await add(2);
    expect(await estimateCommute(over.id)).toBe("busy");
    expect([jobdataCalls, routeCalls]).toEqual([1, 1]);
    const [row] = await db.select().from(t.suggestions).where(eq(t.suggestions.id, over.id));
    expect([row!.commuteCheckedAt, row!.commuteFrom]).toEqual([null, ""]);
    // The user's limit is checked first: the shared counters only saw the one estimate that ran.
    expect([await counter("ors:minute", 60), await counter("ors:day", 86_400)]).toEqual([1, 1]);
    // The next hour tries again.
    rateLimitClock.now = () => NOW + 3_600_000;
    expect(await estimateCommute(over.id)).toBe("estimated");
  });

  it("25 a minute and 1,200 a day shared by everyone", async () => {
    const { user, add } = await setup();
    for (let i = 0; i < 25; i++) await overLimit("ors:minute", 25, 60);
    const s = await add(3);
    expect(await estimateCommute(s.id)).toBe("busy");
    expect(await counter(`commute:${user.id}`, 3600)).toBe(1);
    expect(await counter("ors:day", 86_400)).toBeNull(); // not counted once the minute is used up
    rateLimitClock.now = () => NOW + 60_000;
    for (let i = 0; i < 1200; i += 100) await overLimit("ors:day", 1200, 86_400, { amount: 100 });
    expect(await estimateCommute(s.id)).toBe("busy");
    expect(jobdataCalls + routeCalls).toBe(0);
  });
});

describe("caps on held connections and processes", () => {
  it("refuses an event stream beyond the per-user maximum", async () => {
    const cookie = await sessionCookie("live@example.com");
    const [user] = await db.select().from(t.users).where(eq(t.users.email, "live@example.com"));
    const ends = Array.from({ length: MAX_STREAMS_PER_USER }, () => subscribe(user!.id, () => {}));
    try {
      const refused = await call("GET", "/events", { headers: { cookie } });
      expect([refused.status, await refused.text()]).toEqual([429, TOO_MANY_REQUESTS]);
    } finally {
      for (const end of ends) end();
    }
  });

  it("runs at most two typst processes; a long queue is refused", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fake-typst-"));
    const bin = join(dir, "typst");
    writeFileSync(bin, "#!/bin/sh\ncat > /dev/null\nsleep 0.2\nprintf '%%PDF-1.7'\n");
    chmodSync(bin, 0o755);
    const savedBin = process.env.TYPST_BIN;
    process.env.TYPST_BIN = bin;
    try {
      const started = Date.now();
      const renders = Array.from({ length: MAX_RENDERS + MAX_WAITING }, () => renderPdf("letter", {}));
      await expect(renderPdf("letter", {})).rejects.toBeInstanceOf(RenderError);
      const done = await Promise.all(renders);
      expect(done.every((r) => r.pdf.toString() === "%PDF-1.7")).toBe(true);
      // 22 renders of 0.2 s, two at a time: at least 11 rounds.
      expect(Date.now() - started).toBeGreaterThanOrEqual(11 * 200 - 50);
      expect((await renderPdf("letter", {})).pdf.toString()).toBe("%PDF-1.7"); // slots were handed back
    } finally {
      if (savedBin === undefined) delete process.env.TYPST_BIN;
      else process.env.TYPST_BIN = savedBin;
    }
  });
});
