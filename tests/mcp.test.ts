// The MCP server, an external contract: every recorded request
// (tests/fixtures/mcp.json) is replayed in order against the new routes with the same
// data, job database, job agent and model. The answers are snapshots (__snapshots__/mcp.test.ts.snap): the SDK server
// words and orders them differently from the old app. After a deliberate change, `bunx vitest run tests/mcp.test.ts -u`
// and read the diff. What went to the job database, the agent and the model, and the stored jobs, notes and
// suggestions, must still match the old app.
//
// Known differences, patched into the expectation: a job without tags has [] (the column is not
// nullable; the old one was null until first set); the analysis record has no parser_version (the new analysis has
// one row per job); the model's answer is schema-checked, so the recording's non-string source id is left out.
import { asc, eq, isNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encryptSecret } from "../src/lib/server/ai/crypto.ts";
import * as schema from "../src/lib/server/db/schema/index.ts";
import { removeFakeModel, useFakeModel, type FakeModel } from "../src/lib/server/ai/fake.ts";
import { hashTokenKey } from "../src/lib/server/features/accounts/tokens.ts";
import { berlinToday } from "../src/lib/server/features/jobs/rules.ts";
import { limits } from "../src/lib/server/features/mcp/protocol.ts";
import { rateLimitClock, resetRateLimits } from "../src/lib/server/http/rate-limit.ts";
import { agentClient } from "../src/lib/server/integrations/agent.ts";
import { jobdataClient } from "../src/lib/server/integrations/jobdata.ts";
import * as mcp from "../src/routes/mcp/+server.ts";
import * as mcpKey from "../src/routes/mcp/[key]/+server.ts";
import recorded from "./fixtures/mcp.json" with { type: "json" };
import { createUser, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

interface Case {
  name: string;
  method: string;
  path: string;
  headers: Record<string, string>;
  raw: string | null;
  sent: Record<string, unknown>[];
}

type Handler = (event: {
  request: Request;
  url: URL;
  params: Record<string, string>;
  getClientAddress: () => string;
}) => Promise<Response>;
type Route = Partial<Record<"POST" | "fallback", Handler>>;

/** What every MCP client sends with a POST (the recordings had no Accept header; the SDK requires it). */
const CLIENT = { Accept: "application/json, text/event-stream" };

/** One request through the route module, as SvelteKit dispatches it. */
async function request(
  method: string,
  path: string,
  init: { body?: string; headers?: Record<string, string>; ip?: string } = {},
) {
  const url = new URL(path, "https://app.example.com");
  const key = /^\/mcp\/([^/]+)$/.exec(url.pathname)?.[1];
  const route = (key ? mcpKey : mcp) as unknown as Route;
  const handler = (method === "POST" ? route.POST : undefined) ?? route.fallback!;
  const headers = {
    ...(init.body !== undefined ? { "Content-Type": "application/json", ...CLIENT } : {}),
    ...init.headers,
  };
  return handler({
    request: new Request(url, { method, body: init.body, headers }),
    url,
    params: key ? { key } : {},
    getClientAddress: () => init.ip ?? "192.0.2.1",
  });
}

const ENV = {
  APP_SITE_URL: "https://app.example.com",
  AGENT_SECRET: "agent-secret",
  AGENT_URL: "https://agent.example",
  JOBDATA_URL: "https://data.example",
  PUBLIC_SITE_URL: "https://data.example",
  JOBDATA_API_KEY: "jobs_test",
};
const saved: Record<string, string | undefined> = {};
const realJobdata = jobdataClient.fetch;
const realAgent = agentClient.fetch;
const realNow = rateLimitClock.now;
let fake: FakeModel;

beforeEach(async () => {
  for (const [name, value] of Object.entries(ENV)) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
  await resetRateLimits();
  fake = useFakeModel();
});

afterEach(() => {
  for (const name of Object.keys(ENV))
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  jobdataClient.fetch = realJobdata;
  agentClient.fetch = realAgent;
  rateLimitClock.now = realNow;
  limits.request = 512 * 1024;
  limits.result = 1024 * 1024;
  limits.response = 2 * 1024 * 1024;
  removeFakeModel();
});

const BASE = Date.UTC(2026, 10, 1, 12);
const at = (hours: number) => new Date(BASE + hours * 3600_000);

/** The data the requests were recorded with, in the same order so the ids are the same. */
async function oldData() {
  const ada = await createUser({ email: "ada@example.org", firstName: "Ada", lastName: "Lovelace" });
  const bob = await createUser({ email: "bob@example.org", firstName: "Bob" });
  const gone = await createUser({ email: "gone@example.org", isActive: false });
  for (const [user, key] of [
    [ada, recorded.keys.ada],
    [bob, recorded.keys.bob],
    [gone, recorded.keys.gone],
  ] as const)
    await db
      .insert(schema.apiTokens)
      .values({ userId: user.id, name: "Test", keyHash: hashTokenKey(key), hint: key.slice(-4) });

  const job = async (ownerId: number, n: number, fields: Partial<typeof schema.jobs.$inferInsert>) =>
    db.insert(schema.jobs).values({
      ownerId,
      url: `https://x.io/${n}`,
      canonicalUrl: `https://x.io/${n}`,
      createdAt: at(n),
      updatedAt: at(n + 100),
      ...fields,
    });
  await job(ada.id, 1, { title: "Data Analyst", company: "Acme", location: "Tübingen", tags: ["Daten"] });
  await job(ada.id, 2, {
    title: "Junior Managers Program (Trainee)",
    company: "Robert Bosch GmbH",
    location: "Stuttgart",
    status: "APPLIED",
    applicationDate: "2026-11-03",
    workMode: "hybrid",
    viewedAt: at(5),
    listingUnavailableAt: at(200),
  });
  await job(bob.id, 3, { title: "Secret", company: "Other GmbH" });
  await job(ada.id, 4, {});
  // The old saves added four suggested steps (deleted again): the recorded actions start at id 5.
  const steps = await db
    .insert(schema.jobActions)
    .values([1, 2, 3, 4].map(() => ({ ownerId: ada.id, title: "Schritt" })))
    .returning({ id: schema.jobActions.id });
  for (const step of steps) await db.delete(schema.jobActions).where(eq(schema.jobActions.id, step.id));

  await db.insert(schema.jobSnapshots).values({
    jobId: 1,
    capturedAt: at(1),
    sourceUrl: "https://x.io/1",
    source: "link",
    pageTitle: "Data Analyst",
    rawText: "Wir suchen eine Analystin.\nPython, SQL.",
    structuredData: { "@type": "JobPosting", title: "Data Analyst" },
  });
  await db.insert(schema.jobAnalysis).values({
    jobId: 1,
    snapshotId: 1,
    status: "ready",
    inputFingerprint: "recorded",
    title: "Data Analyst",
    company: "Acme",
    location: "Tübingen",
    description: "<p>Wir suchen eine <b>Analystin</b> &amp; mehr.</p><ul><li>Python</li><li>SQL</li></ul>",
    employmentType: "FULL_TIME",
    remoteType: "hybrid",
    salaryMin: "45000",
    salaryMax: "60000",
    salaryCurrency: "EUR",
    validThrough: "2020-11-15T23:59",
    updatedAt: at(2),
  });
  await db
    .insert(schema.analysisResults)
    .values({ jobId: 1, kind: "digest", status: "ready", data: { role: "Daten auswerten" } as never });
  await db.insert(schema.jobSnapshots).values({
    jobId: 2,
    capturedAt: at(3),
    sourceUrl: "https://x.io/2",
    source: "extension",
    rawText: "Trainee-Programm bei Bosch.",
  });
  await db.insert(schema.jobImports).values({ jobId: 4, source: "mcp", state: "pending", updatedAt: at(4) });

  const [profile] = await db
    .insert(schema.profiles)
    .values({
      userId: ada.id,
      city: "Tübingen",
      country: "Deutschland",
      skills: ["Python", "SQL"],
      wantedJobTypes: ["Werkstudent"],
      wantedFields: ["Data Science"],
      excludedKeywords: ["Vertrieb"],
      searchNotes: "Gern mit Team",
      writingNotes: "kurz",
    })
    .returning();
  // Every user has a profile from registration on (the old get_profile created bob's on first read).
  await db.insert(schema.profiles).values({ userId: bob.id });
  await db.insert(schema.experiences).values([
    {
      profileId: profile!.id,
      title: "Werkstudent",
      company: "ACME",
      location: "Köln",
      start: "2024-03-01",
      end: "2025-02-01",
      description: "Daten aufbereitet",
    },
    { profileId: profile!.id, title: "Praktikum", company: "Beta", start: "2025-04-01" },
  ]);
  await db.insert(schema.educations).values([
    { profileId: profile!.id, institution: "Uni Tübingen", degree: "M.Sc. Informatik", start: "2025-10-01" },
    {
      profileId: profile!.id,
      institution: "FH Köln",
      degree: "B.Sc.",
      start: "2021-10-01",
      end: "2024-09-01",
      description: "Thesis über Daten",
    },
    { profileId: profile!.id, institution: "Uni Zukunft", degree: "Dr.", end: "2099-09-01" },
  ]);

  const note = (ownerId: number, jobId: number | null, text: string, n: number, fields = {}) =>
    db.insert(schema.notes).values({ ownerId, jobId, text, createdAt: at(n), ...fields });
  await note(ada.id, 1, "Mein Portfolio ausführlicher erklären", 10);
  await note(ada.id, 1, "Fragen, die kommen könnten:\n• Warum wir?", 11, { source: "ai", isInterview: true });
  await note(ada.id, 2, "Gespräch am Montag", 12);
  await note(bob.id, 3, "Geheime fremde Notiz", 13);
  await note(ada.id, null, "Lose Notiz", 14);
  await db
    .insert(schema.contacts)
    .values({ jobId: 1, salutation: "Frau", name: "Kim Berg", role: "HR", email: "kim@acme.example" });
  await db.insert(schema.jobActions).values({
    ownerId: ada.id,
    jobId: 1,
    title: "Gespräch",
    dueDate: "2026-11-20",
    dueTime: "14:30:00",
    isInterview: true,
    category: "interview",
  });
  await db.insert(schema.interviewRounds).values({
    jobId: 1,
    appointmentId: 5,
    endTime: "15:30:00",
    location: "Video-Call",
    contactId: 1,
    reflection: "Präsentation lief besonders gut",
    rating: 5,
    updatedAt: at(20),
  });
  await db.insert(schema.interviewItems).values({
    jobId: 1,
    prompt: "Warum wir?",
    tip: "Firma kennen",
    answer: "Wegen der Daten",
    prepared: true,
    source: "ai",
    sourceNoteId: 2,
    createdAt: at(21),
    updatedAt: at(22),
  });
  await db
    .insert(schema.coverLetters)
    .values({ jobId: 1, text: "Sehr geehrte Frau Berg,", contactId: 1, updatedAt: at(23) });
  await db.insert(schema.coverLetterVersions).values({ letterId: 1, text: "Erster Entwurf", createdAt: at(24) });
  await db
    .insert(schema.jobActions)
    .values({ ownerId: ada.id, title: "Lebenslauf aktualisieren", dueDate: "2026-11-25" });
  await db.insert(schema.jobActions).values({ ownerId: bob.id, jobId: 3, title: "Geheime Aufgabe" });
  await db.insert(schema.feedback).values({ userId: ada.id, text: "Tolle App", page: "/jobs/1", createdAt: at(25) });
  await db.insert(schema.listingFeedback).values([
    {
      ownerId: ada.id,
      canonicalUrl: "https://x.io/preferred",
      title: "Bevorzugte Datenrolle",
      vote: 1,
      updatedAt: at(26),
    },
    // Saved at the recording's clock (microseconds cut to what a Date holds, see RECORDED_AT).
    {
      ownerId: bob.id,
      canonicalUrl: "https://x.io/secret",
      title: "Geheimes Feedback",
      vote: -1,
      updatedAt: new Date("2026-12-10T16:58:30.108Z"),
    },
  ]);
  await db.insert(schema.suggestions).values([
    {
      ownerId: ada.id,
      jobdataId: "00000000-0000-0000-0000-000000000001",
      title: "Study Nurse",
      company: "UKT",
      location: "Tübingen",
      url: "https://y.io/s",
      snippet: "Pflege ".repeat(100),
      tags: ["Vollzeit"],
      fitReason: "passt",
      foundAt: at(30),
    },
    {
      ownerId: ada.id,
      jobdataId: "00000000-0000-0000-0000-000000000002",
      title: "Weg",
      url: "https://y.io/w",
      foundAt: at(31),
      dismissedAt: at(32),
    },
    {
      ownerId: bob.id,
      jobdataId: "00000000-0000-0000-0000-000000000003",
      title: "Fremd",
      url: "https://y.io/f",
      foundAt: at(33),
    },
    {
      ownerId: ada.id,
      jobdataId: "00000000-0000-0000-0000-000000000004",
      title: "Früher",
      company: "Alt",
      url: "https://y.io/old",
      foundAt: at(-100),
    },
  ]);
}

// ---- The job database, the job agent and the model, faked at their HTTP boundary as the recorder did ----

type Sent = Record<string, unknown>;
let sent: Sent[] = [];
const hit = (n: number, fields: Record<string, unknown> = {}) => ({
  id: `00000000-0000-0000-0000-0000000001${String(n).padStart(2, "0")}`,
  title: `Job ${n}`,
  company_name: "ACME",
  location_text: "Berlin",
  canonical_url: `https://hits.example/${n}`,
  snippet: "…".repeat(450),
  posted_at: "2026-11-20T08:00:00Z",
  ...fields,
});
const jobdata: { answer: unknown; error: (() => Response | Error) | null } = { answer: null, error: null };
const watches: Record<string, unknown>[] = [
  {
    id: 4,
    name: "Daten",
    every_hours: 168,
    last_run: 1793000000,
    last_count: 3,
    last_error: "",
    query: "q=daten&location=Berlin",
    brief: "Daten",
    created_at: 1792000000,
  },
];

function fakeJobdata() {
  jobdataClient.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    sent.push({ to: "jobdata", url: String(input), key: new Headers(init?.headers).get("X-API-Key") });
    const error = jobdata.error?.();
    if (error instanceof Error) throw error;
    return error ?? new Response(JSON.stringify(jobdata.answer));
  }) as typeof fetch;
}

function fakeAgent(down = false) {
  agentClient.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (down) throw new Error("down");
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    sent.push({ to: "agent", method, url: String(input), body });
    if (method === "POST") {
      watches.push({
        id: 5 + watches.length,
        name: body!.name,
        every_hours: body!.every_hours,
        last_run: null,
        last_count: null,
        last_error: "",
        query: body!.query,
        brief: body!.brief,
        created_at: 1793500000,
      });
      return new Response(JSON.stringify(watches.at(-1)));
    }
    return new Response(JSON.stringify({ watches }));
  }) as typeof fetch;
}

const refusal =
  (body: string, status = 422) =>
  () =>
    new Response(body, { status });

/** What each recorded case needs set up first (the recorder's state changes between cases). */
const BEFORE: Record<string, () => Promise<void> | void> = {
  find_jobs: () => {
    jobdata.answer = {
      results: [
        hit(0, { canonical_url: "https://x.io/1?utm_source=x", offer_type: "praktikum", remote_type: "hybrid" }),
        hit(1, {
          salary_min: 45000,
          salary_max: 60000,
          salary_currency: "EUR",
          salary_period: "year",
          employment_type: ["full_time"],
          entry_level: true,
        }),
        hit(2, { posted_at: null }),
      ],
      page: 1,
      has_more: false,
      candidate_count: 3,
      hints: ["Hinweis"],
    };
  },
  "find_jobs deep offset": () => {
    jobdata.answer = {
      results: Array.from({ length: 100 }, (_, n) => hit(n)),
      page: 2,
      has_more: true,
      candidate_count: 340,
    };
  },
  "find_jobs 422": () => {
    jobdata.error = refusal(JSON.stringify({ detail: "Ort „Xy“ nicht gefunden" }));
  },
  "find_jobs 422 list": () => {
    jobdata.error = refusal(
      JSON.stringify({ detail: [{ msg: "Input should be less than or equal to 500" }, { msg: "zweiter" }, "x"] }),
    );
  },
  "find_jobs 422 not JSON": () => {
    jobdata.error = refusal("<html>");
  },
  "find_jobs 429": () => {
    jobdata.error = refusal("", 429);
  },
  "find_jobs down": () => {
    jobdata.error = () => new Error("down");
  },
  "ask_assistant without AI": () => {
    jobdata.error = null;
  },
  ask_assistant: async () => {
    await db.delete(schema.llmSettings).where(isNull(schema.llmSettings.userId));
    await db.insert(schema.llmSettings).values({ provider: "mistral", model: "shared", apiKey: encryptSecret("k") });
    fake.answer({
      answer: "Deine Präsentation lief gut.",
      source_ids: ["interview_session:1", "note:1", "note:999", "job:3", "note:1", "job:1", "action:5"],
    });
  },
  "ask_assistant provider error": () => {
    fake.fail(new Error("secret-api-key"));
  },
  "ask_assistant as bob": () => {
    fake.answer({ answer: "Unklar.", source_ids: [] });
  },
  "save_search_agent agent down": () => fakeAgent(true),
  "save_search_agent not set up": () => {
    fakeAgent();
    delete process.env.AGENT_SECRET;
  },
  "61st message": async () => {
    process.env.AGENT_SECRET = "agent-secret";
    rateLimitClock.now = () => 1_700_000_000_000;
    await resetRateLimits();
    const batch = JSON.stringify(Array.from({ length: 10 }, (_, id) => ({ jsonrpc: "2.0", id, method: "ping" })));
    for (let i = 0; i < 6; i++)
      await request("POST", "/mcp", { body: batch, headers: { Authorization: `Bearer ${recorded.keys.ada}` } });
  },
  "batch over the remaining limit": async () => {
    const ping = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });
    for (let i = 0; i < 58; i++)
      await request("POST", "/mcp", { body: ping, headers: { Authorization: `Bearer ${recorded.keys.bob}` } });
  },
  "find_jobs 1 of 10": () => {
    rateLimitClock.now = () => 1_700_000_120_000;
    jobdata.answer = { results: [], page: 1, has_more: false, candidate_count: 0 };
  },
  "request too large": () => {
    limits.request = 32;
  },
  "result too large": () => {
    limits.request = 512 * 1024;
    limits.result = 100;
  },
  "response too large": () => {
    limits.result = 1024 * 1024;
    limits.response = 100;
  },
};

/** Cases recorded with the rate limit on: the counters carry over from one to the next. */
const LIMITED = new Set(["61st message", "rate limit is per user", "batch over the remaining limit"]);
const limited = (name: string) => LIMITED.has(name) || /^find_jobs (\d+ of 10|11th)/.test(name);

/** A timestamp the recorder did not fix (bob's listing vote): the recording day, to the millisecond here. */
const RECORDED_AT = ["<today>T16:58:30.108414+00:00", "2026-12-10T16:58:30.108000+00:00"] as const;

/** An answer as the snapshot keeps it: parsed, without the day and the random name of the untrusted-data fence. */
function masked(body: string, today: string): unknown {
  const text = body.replaceAll(today, "<today>").replace(/untrusted-[0-9a-f]{16}/g, "untrusted-<random>");
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** The documented differences (see the top of this file), applied to an old prompt. */
const patchPrompt = (text: string) =>
  text
    .replaceAll(...RECORDED_AT)
    .replaceAll('"tags":null', '"tags":[]')
    .replaceAll('"parser_version":1,', "");

/** Links saved without the app having shown them: kept, not loaded (the old app loaded any link). */
const NOT_OFFERED = new Set(["https://y.io/jobs/1", "https://y.io/jmp", "https://y.io/t"]);

const HEADERS = ["Content-Type", "WWW-Authenticate", "Allow", "Cache-Control", "Referrer-Policy", "Retry-After"];

describe("MCP server (recorded from the old app)", () => {
  it("answers every recorded request, and sends and stores what the old server did", async () => {
    await oldData();
    fakeJobdata();
    fakeAgent();
    const today = berlinToday();
    const cases = recorded.cases as unknown as Case[];
    expect(cases).toHaveLength(152);
    for (const c of cases) {
      await BEFORE[c.name]?.();
      if (!limited(c.name)) await resetRateLimits();
      sent = [];
      const calls = fake.calls.length;
      const response = await request(c.method, c.path, {
        body: c.method === "POST" ? (c.raw ?? "") : undefined,
        headers: c.headers,
      });
      const body = await response.text();
      const headers = Object.fromEntries(
        HEADERS.filter((name) => response.headers.has(name)).map((name) => [name, response.headers.get(name)]),
      );
      const models = fake.calls.slice(calls).map((call) => ({ to: "model", schema: call.name, prompt: call.prompt }));
      expect.soft({ status: response.status, headers, body: masked(body, today) }).toMatchSnapshot(c.name);
      const expectedSent = c.sent.map((s) =>
        s.to === "model" ? { ...s, prompt: patchPrompt(String(s.prompt)).replaceAll("<today>", today) } : s,
      );
      expect.soft([...sent, ...models], `${c.name}: sent`).toEqual(expectedSent);
      if (c.name === "get_suggestions not set up") {
        // The writes are done: the stored state must be the old one.
        const jobRows = await db.select().from(schema.jobs).orderBy(asc(schema.jobs.id));
        const imports = await db.select().from(schema.jobImports);
        const snapshots = await db.select().from(schema.jobSnapshots).orderBy(asc(schema.jobSnapshots.id));
        expect(
          jobRows.map((j) => ({
            id: j.id,
            owner: j.ownerId,
            url: j.url,
            canonical_url: j.canonicalUrl.startsWith("manual:") ? "manual:" : j.canonicalUrl,
            title: j.title,
            company: j.company,
            location: j.location,
            status: j.status,
            import: imports.find((i) => i.jobId === j.id)?.state ?? null,
            snapshots: snapshots
              .filter((s) => s.jobId === j.id)
              .map((s) => ({ source: s.source, raw_text: s.rawText })),
            updated_today: j.updatedAt.toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" }) === today,
          })),
        ).toEqual(
          recorded.state.jobs.map((j) => ({
            ...j,
            import: NOT_OFFERED.has(j.url) ? "failed" : j.import,
            canonical_url: j.canonical_url.startsWith("manual:") ? "manual:" : j.canonical_url,
          })),
        );
        const noteRows = await db.select().from(schema.notes).orderBy(asc(schema.notes.id));
        expect(
          noteRows.map((n) => ({
            job: n.jobId,
            text: n.text,
            source: n.source,
            kind: n.kind,
            is_interview: n.isInterview,
          })),
        ).toEqual(recorded.state.notes);
        const suggestionRows = await db.select().from(schema.suggestions).orderBy(asc(schema.suggestions.id));
        expect(suggestionRows.map((s) => s.jobdataId.replaceAll("-", ""))).toEqual(recorded.state.suggestions);
      }
    }
  });
});

// ask_assistant runs on the user's shared-key
// budget; a failed call costs nothing.
describe("ask_assistant on the AI allowance", () => {
  it("charges the shared budget for an answer and nothing for a provider error", async () => {
    const user = await createUser({ email: "ada@example.org" });
    await db
      .insert(schema.apiTokens)
      .values({ userId: user.id, name: "Test", keyHash: hashTokenKey("k-0123456789"), hint: "6789", scope: "mcp" });
    await db.delete(schema.llmSettings).where(isNull(schema.llmSettings.userId));
    await db.insert(schema.llmSettings).values({ provider: "mistral", model: "shared", apiKey: encryptSecret("k") });
    const ask = async () => {
      const response = await request("POST", "/mcp/k-0123456789", {
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "ask_assistant", arguments: { question: "Was lief gut?" } },
        }),
      });
      return ((await response.json()) as { result: { isError?: boolean; structuredContent?: { answer: string } } })
        .result;
    };
    const tokens = async () =>
      (await db.select().from(schema.aiAllowances).where(eq(schema.aiAllowances.userId, user.id)))[0]?.sharedTokens ??
      0;

    fake.answer({ answer: "Antwort", source_ids: [] }, { input: 800, output: 200 });
    const answered = await ask();
    expect(answered.isError).toBeUndefined();
    expect(answered.structuredContent!.answer).toBe("Antwort");
    expect(fake.calls[0]!.config).toMatchObject({ provider: "mistral", model: "shared" });
    expect(await tokens()).toBe(1000);

    fake.fail(new Error("private-provider-error"));
    const failed = await ask();
    expect(failed).toEqual({
      content: [{ type: "text", text: "Die KI ist gerade nicht erreichbar. Versuch es später noch einmal." }],
      isError: true,
    });
    expect(await tokens()).toBe(1000);
  });
});
