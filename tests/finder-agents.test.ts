// The job agent's callbacks, an external contract: every recorded case
// (tests/fixtures/agent-api.json) is replayed in order and must answer byte for byte; then the stored suggestions and agent records must match, too.
import { asc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  educations,
  experiences,
  jobs,
  listingFeedback,
  profiles,
  searchAgents,
  suggestions,
} from "../src/lib/server/db/schema/index.ts";
import { agentMailTask } from "../src/lib/server/features/finder/tasks.ts";
import { drain, stopBoss } from "../src/lib/server/queue/boss.ts";
import * as legacyContext from "../src/routes/api/agent/context/+server.ts";
import * as legacyHits from "../src/routes/api/agent/hits/+server.ts";
import * as context from "../src/routes/api/v1/agent/context/+server.ts";
import * as hits from "../src/routes/api/v1/agent/hits/+server.ts";
import recorded from "./fixtures/agent-api.json" with { type: "json" };
import { createUser, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

interface Case {
  name: string;
  method: string;
  path: string;
  body: unknown;
  raw: string | null;
  contentType: string;
  headers: Record<string, string>;
  status: number;
  responseHeaders: Record<string, string>;
  response: string;
}

type Handler = (event: { request: Request }) => Promise<Response>;
type Route = Partial<Record<"GET" | "POST" | "HEAD" | "fallback", Handler>>;

const ROUTES: Record<string, Route> = {
  "/api/v1/agent/context": context as Route,
  "/api/v1/agent/hits": hits as Route,
  "/api/agent/context": legacyContext as Route,
  "/api/agent/hits": legacyHits as Route,
};

/** One request through the route module, as SvelteKit dispatches it (a method without handler goes to `fallback`). */
async function call(method: string, path: string, init: { body?: string; headers?: Record<string, string> } = {}) {
  const url = new URL(path, "http://app.test");
  const route = ROUTES[url.pathname];
  if (!route) throw new Error(`no route ${url.pathname}`);
  const handler = route[method as "GET" | "POST" | "HEAD"] ?? route.fallback;
  const request = new Request(url, { method, body: init.body, headers: init.headers });
  return handler!({ request });
}

beforeEach(() => {
  process.env.AGENT_SECRET = "agent-secret";
});

afterEach(async () => {
  delete process.env.AGENT_SECRET;
  await drain(agentMailTask);
});

afterAll(async () => {
  await stopBoss({ graceful: false });
});

const at = (iso: string) => new Date(iso);

/** The old recorder's data, step by step (same ids: the tables restart at 1). */
async function oldUsers() {
  await createUser({ email: "ada@example.org", firstName: "Ada" });
  await createUser({ email: "gone@example.org", isActive: false });
}

async function profileWithoutConsent(userId: number) {
  await db.insert(profiles).values({
    userId,
    excludedKeywords: ["Consulting", "Vertrieb"],
    aiMatching: false,
    city: "Köln",
    skills: ["Python", "SQL"],
    wantedJobTypes: ["Werkstudent"],
    wantedFields: ["Data Science"],
    maxCommuteMinutes: 45,
    commuteMode: "transit",
    searchRadiusKm: 30,
    workModePreference: "hybrid",
    searchNotes: "Gern  mit\nTeam",
  });
}

async function material(userId: number) {
  const [profile] = await db
    .update(profiles)
    .set({ aiMatching: true })
    .where(eq(profiles.userId, userId))
    .returning({ id: profiles.id });
  const profileId = profile!.id;
  await db.insert(experiences).values([
    {
      profileId,
      title: "Werkstudent",
      company: "ACME",
      start: "2024-03-01",
      end: "2025-02-01",
      description: "Daten\n aufbereitet",
    },
    { profileId, title: "Praktikum", company: "Beta", start: "2025-04-01", description: "" },
  ]);
  await db.insert(educations).values([
    { profileId, institution: "Uni Köln", degree: "B.Sc. Informatik", start: "2021-10-01", end: "2024-09-01" },
    { profileId, institution: "Schule", degree: "", description: "Abitur" },
  ]);
  const base = at("2026-11-01T12:00:00Z").getTime();
  const day = 86_400_000;
  const hour = 3_600_000;
  const dismissed: [string, string][] = [
    ["Senior Dev", "zu senior"],
    ["Sales", ""],
    ["Berater", "Consulting"],
  ];
  await db.insert(suggestions).values(
    dismissed.map(([title, reason], i) => ({
      ownerId: userId,
      jobdataId: `00000000-0000-0000-0000-00000000000${i + 1}`,
      title,
      company: "ACME",
      location: "Berlin",
      url: `https://x.example/${i + 1}`,
      dismissedAt: new Date(base + (i + 1) * day),
      dismissReason: reason,
    })),
  );
  const saved = ["Werkstudent Python", "", "Data Analyst"];
  await db.insert(jobs).values(
    saved.map((title, i) => ({
      ownerId: userId,
      url: `https://jobs.example/${i + 1}`,
      canonicalUrl: `https://jobs.example/${i + 1}`,
      title,
      updatedAt: new Date(base + (i + 1) * hour),
    })),
  );
  const votes: [string, number][] = [
    ["Gut", 1],
    ["Schlecht", -1],
    ["Auch gut", 1],
  ];
  await db.insert(listingFeedback).values(
    votes.map(([title, vote], i) => ({
      ownerId: userId,
      canonicalUrl: `https://l.example/${i + 1}`,
      title,
      vote,
      updatedAt: new Date(base + (i + 1) * hour),
    })),
  );
}

const STEPS: Record<string, (userId: number) => Promise<void> | void> = {
  "context: no AI consent": profileWithoutConsent,
  "context: with material": material,
  "context: no secret configured, empty token": () => {
    process.env.AGENT_SECRET = "";
  },
};

describe("the job agent's callbacks (recorded from the old app)", () => {
  it("answers every recorded request as the old app did, and stores what it stored", async () => {
    await oldUsers();
    for (const recordedCase of recorded.cases as Case[]) {
      await STEPS[recordedCase.name]?.(1);
      const body = recordedCase.raw ?? (recordedCase.method === "GET" ? undefined : JSON.stringify(recordedCase.body));
      const headers: Record<string, string> = { ...recordedCase.headers };
      if (body !== undefined) headers["content-type"] = recordedCase.contentType;
      const response = await call(recordedCase.method, recordedCase.path, { body, headers });
      const text = await response.text();
      expect.soft(response.status, recordedCase.name).toBe(recordedCase.status);
      for (const [name, value] of Object.entries(recordedCase.responseHeaders))
        expect.soft(response.headers.get(name), `${recordedCase.name}: ${name}`).toBe(value);
      if (recordedCase.raw === "{")
        // Python's JSON error text differs from JavaScript's; the shape is the contract.
        expect.soft(JSON.parse(text).detail, recordedCase.name).toMatch(/^JSON parse error - /);
      else expect.soft(text, recordedCase.name).toBe(recordedCase.response);
    }
    const stored = await db
      .select()
      .from(suggestions)
      .leftJoin(searchAgents, eq(searchAgents.id, suggestions.agentId))
      .where(eq(suggestions.ownerId, 1))
      .orderBy(asc(suggestions.jobdataId));
    expect(
      stored
        .filter((row) => !row.suggestions.dismissedAt)
        .map(({ suggestions: s, search_agents: agent }) => ({
          jobdata_id: s.jobdataId,
          title: s.title,
          company: s.company,
          location: s.location,
          url: s.url,
          snippet: s.snippet,
          tags: s.tags,
          fit_reason: s.fitReason,
          posted_at: s.postedAt ? s.postedAt.toISOString().replace(".000Z", "+00:00") : null,
          agent_watch: agent?.watchId ?? null,
        })),
    ).toEqual(recorded.suggestions);
    const agents = await db.select().from(searchAgents).orderBy(asc(searchAgents.id));
    expect(agents.map((agent) => ({ watch_id: agent.watchId, found: agent.found }))).toEqual(recorded.agents);
  });
});

describe("the callbacks beyond the recording", () => {
  const hit = (n: number) => ({
    id: `00000000-0000-0000-0000-0000000002${String(n).padStart(2, "0")}`,
    title: `Job ${n}`,
    company_name: "ACME",
    location_text: "Berlin",
    canonical_url: `https://hits.example/${n}`,
    snippet: "",
  });
  const deliver = (body: unknown) =>
    call("POST", "/api/v1/agent/hits", {
      body: JSON.stringify(body),
      headers: { authorization: "Bearer agent-secret", "content-type": "application/json" },
    });

  it("stores a delivery all or nothing", async () => {
    const user = await createUser();
    const response = await deliver({ owner: String(user.id), watch_id: 3, hits: [hit(1), { ...hit(2), id: "x" }] });
    expect(response.status).toBe(400);
    expect(await db.select().from(suggestions)).toEqual([]);
    expect(await db.select().from(searchAgents)).toEqual([]);
  });

  it("applies the agent's Passung and hand-set filters to its hits", async () => {
    const user = await createUser();
    await db.insert(searchAgents).values({ ownerId: user.id, watchId: 5, hand: { remote_modes: ["remote"] } });
    const response = await deliver({
      owner: String(user.id),
      watch_id: 5,
      hits: [
        { ...hit(1), remote_type: "remote" },
        { ...hit(2), remote_type: "onsite" },
      ],
    });
    expect(await response.json()).toEqual({ created: 1 });
    const rows = await db.select({ title: suggestions.title }).from(suggestions);
    expect(rows).toEqual([{ title: "Job 1" }]);
  });

  it("answers HEAD like GET without a body", async () => {
    await createUser();
    const response = await call("HEAD", "/api/v1/agent/context?owner=1", {
      headers: { authorization: "Bearer agent-secret" },
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
  });

  it("refuses everything while no secret is configured", async () => {
    delete process.env.AGENT_SECRET;
    const user = await createUser();
    const response = await call("GET", `/api/v1/agent/context?owner=${user.id}`, {
      headers: { authorization: "Bearer " },
    });
    expect(response.status).toBe(401);
  });
});
