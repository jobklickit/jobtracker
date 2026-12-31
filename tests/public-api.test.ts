// The public API for the browser extension and scripts, its CORS rules and the discovery documents: an external
// contract. Every recorded case (tests/fixtures/public-api.json) is replayed in order through hooks.server.ts and
// the route modules and must answer the same status, headers and body; the AI prompts and the final state must match too.
import { createHash } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "../src/lib/server/ai/crypto.ts";
import { removeFakeModel, useFakeModel, type FakeModel } from "../src/lib/server/ai/fake.ts";
import * as t from "../src/lib/server/db/schema/index.ts";
import { hashTokenKey } from "../src/lib/server/features/accounts/tokens.ts";
import { pyJsonError } from "../src/lib/server/http/drf.ts";
import { stopBoss } from "../src/lib/server/queue/boss.ts";
import { handle } from "../src/hooks.server.ts";
import recorded from "./fixtures/public-api.json" with { type: "json" };
import { createUser, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

interface Case {
  name: string;
  method: string;
  path: string;
  body: unknown;
  raw: string | null;
  who: "plain" | "session" | "strict";
  contentType: string;
  headers: Record<string, string>;
  status: number;
  responseHeaders: Record<string, string>;
  skipBody: boolean;
  response: string;
}

type Module = Record<string, unknown>;
const load = (path: string) => () => import(/* @vite-ignore */ `../src/routes/${path}/+server.ts`) as Promise<Module>;

// The app's routes the cases reach (SvelteKit's router, as far as these paths go).
const ROUTES: [RegExp, () => Promise<Module>][] = [
  [/^\/api(?:\/v1)?\/jobs\/?$/, load("api/v1/jobs")],
  [/^\/api(?:\/v1)?\/jobs\/(?<id>[^/]+)\/?$/, load("api/v1/jobs/[id]")],
  [/^\/api(?:\/v1)?\/profile\/?$/, load("api/v1/profile")],
  [/^\/api(?:\/v1)?\/fill\/?$/, load("api/v1/fill")],
  [/^\/api(?:\/v1)?\/listings\/preview\/?$/, load("api/v1/listings/preview")],
  [/^\/api(?:\/v1)?\/listings\/rank\/?$/, load("api/v1/listings/rank")],
  [/^\/api(?:\/v1)?\/listings\/feedback\/?$/, load("api/v1/listings/feedback")],
  [/^\/api(?:\/v1)?\/listings\/preferences\/?$/, load("api/v1/listings/preferences")],
  [/^\/api(?:\/v1)?\/listings\/exclusion-suggestions\/?$/, load("api/v1/listings/exclusion-suggestions")],
  [/^\/api\/v1\/agent\/context$/, load("api/v1/agent/context")],
  ...[
    "robots.txt",
    "sitemap.xml",
    "auth.md",
    "docs/api.md",
    "openapi.json",
    ".well-known/api-catalog",
    ".well-known/ai-catalog.json",
    ".well-known/mcp/server-card.json",
    ".well-known/agent-skills/index.json",
    ".well-known/agent-skills/jobklick-jobs/SKILL.md",
  ].map((path) => [new RegExp(`^/${path.replaceAll(".", "\\.")}$`), load(path)] as [RegExp, () => Promise<Module>]),
];

const NOW = new Date(recorded.now);
let ada: typeof t.users.$inferSelect;
let fake: FakeModel;

/** One request through hooks.server.ts; `resolve` dispatches to the route module like SvelteKit. */
async function call(c: Pick<Case, "method" | "path" | "body" | "raw" | "contentType" | "headers" | "who">) {
  const url = new URL(c.path, "https://app.example.com");
  const headers: Record<string, string> = { ...c.headers };
  let body: string | undefined;
  if (c.raw !== null) body = c.raw;
  else if (c.body !== null && c.body !== undefined) body = JSON.stringify(c.body);
  if (body !== undefined) headers["Content-Type"] = c.contentType;
  const request = new Request(url, { method: c.method, headers, body });
  const event = { request, url, params: {} as Record<string, string>, locals: {} as App.Locals, route: { id: null } };
  return handle({
    event: event as never,
    resolve: async (resolved) => {
      // The old test client's force_login: the session belongs to Ada.
      if (c.who !== "plain")
        resolved.locals.user = { id: ada.id, email: ada.email, firstName: ada.firstName, isStaff: false };
      for (const [pattern, module] of ROUTES) {
        const match = pattern.exec(url.pathname);
        if (!match) continue;
        const mod = await module();
        const handler = (mod[c.method] ?? mod.fallback) as (e: unknown) => Promise<Response>;
        return handler({ ...resolved, params: { ...match.groups } });
      }
      return new Response("<h1>Not Found</h1>", {
        status: 404,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  });
}

/** Headers the contract cares about, compared both ways (missing on one side counts). */
const COMPARED = [
  "Content-Type",
  "WWW-Authenticate",
  "Vary",
  "Allow",
  "Location",
  "Deprecation",
  "Link",
  "Access-Control-Allow-Origin",
  "Access-Control-Allow-Headers",
  "Access-Control-Allow-Methods",
  "X-Frame-Options",
  "X-Content-Type-Options",
  "Referrer-Policy",
  "Cross-Origin-Opener-Policy",
];

// Cases where the new app answers differently on purpose or the old test setup had no page.
const ONLY_STATUS = new Set(["negotiation: browser html"]);
// The deprecated `job/` alias of the list is gone: not found, and nothing marks it with a successor.
const REMOVED = new Set([
  "legacy: /api/v1/job/ alias",
  "legacy: /api/job/ alias",
  "legacy: /api/job/ POST",
  "legacy: /api/v1/job without slash",
  "options: /api/v1/job/",
]);
// What the app says about itself, reworded since the recording: snapshots (`vitest run tests/public-api.test.ts -u`).
const REWORDED = new Set([
  "discovery: auth.md",
  "discovery: docs/api.md",
  "discovery: .well-known/agent-skills/jobklick-jobs/SKILL.md",
  "discovery: .well-known/agent-skills/index.json",
  "discovery: .well-known/mcp/server-card.json",
  "discovery: robots.txt",
  "discovery: sitemap.xml",
]);
const PAGES = new Set(["discovery: no OAuth metadata", "discovery: Link header on /login"]);
// Saves: the database stamps created_at itself, and a manual job's key is random.
const SAVES = new Set([
  "jobs: capture",
  "jobs: the same capture again",
  "jobs: link",
  "jobs: manual",
  "jobs: form-encoded link",
]);

const mask = (text: string, name: string) => {
  let out = text.replace(/manual:[0-9a-f-]{36}/g, "manual:<uuid>");
  if (SAVES.has(name)) out = out.replace(/"(created_at|updated_at)":"[^"]+"/g, '"$1":"<now>"');
  return out;
};

async function oldData(step: string) {
  if (step === "jobs: form-encoded link") {
    // An analysis for the first job, a failed import, someone else's job.
    const [snapshot] = await db
      .select({ id: t.jobSnapshots.id })
      .from(t.jobSnapshots)
      .where(eq(t.jobSnapshots.jobId, 1))
      .orderBy(asc(t.jobSnapshots.capturedAt))
      .limit(1);
    const analysis = {
      status: "ready" as const,
      inputFingerprint: `v8:${snapshot!.id}`,
      title: "Data Analyst (m/w/d)",
      company: "ACME GmbH",
      location: "Köln",
      description: "<p>Wir suchen <strong>Python</strong> und SQL.</p>",
      employmentType: "FULL_TIME",
      remoteType: "hybrid",
      salaryMin: "60000",
      salaryMax: "72000.5",
      salaryCurrency: "EUR",
      source: "json-ld",
      descriptionSource: "json-ld",
      datePosted: "2026-11-20",
      validThrough: "2026-12-31",
      contractTerm: "Unbefristet",
      updatedAt: new Date("2026-11-29T08:00:05.5Z"),
    };
    await db
      .insert(t.jobAnalysis)
      .values({ jobId: 1, ...analysis })
      .onConflictDoUpdate({ target: t.jobAnalysis.jobId, set: analysis });
    await db.insert(t.analysisResults).values({
      jobId: 1,
      kind: "requirements",
      status: "ready",
      data: { required: [{ name: "Python", category: "tools" }], optional: [] },
    });
    await db.update(t.jobs).set({ lat: 50.9375, lon: 6.9603, geocodedFor: "ACME GmbH, Köln" }).where(eq(t.jobs.id, 1));
    await db
      .update(t.jobImports)
      .set({ attempts: 2, state: "failed", error: "HTTP 403" })
      .where(eq(t.jobImports.jobId, 2));
    await db.insert(t.jobs).values({
      ownerId: 2,
      url: "https://jobs.example/bob",
      canonicalUrl: "https://jobs.example/bob",
      title: "Bobs Stelle",
    });
    // Fixed timestamps for the reads below (the saves ran at NOW); last, as any change of a job moves updated_at.
    const all = await db
      .select({ id: t.jobs.id })
      .from(t.jobs)
      .where(eq(t.jobs.ownerId, ada.id))
      .orderBy(asc(t.jobs.id));
    for (const [index, job] of all.entries())
      await db
        .update(t.jobs)
        .set({
          createdAt: new Date(NOW.getTime() - (10 - index - 1) * 86_400_000),
          updatedAt: new Date(NOW.getTime() - (index + 1) * 3_600_000),
        })
        .where(eq(t.jobs.id, job.id));
  }
  if (step === "legacy: /api/v1/job without slash")
    // Jobs 1 and 3 were both changed at the frozen NOW; SQLite returned the tie in id order (the AI's liked jobs).
    await db
      .update(t.jobs)
      .set({ updatedAt: new Date(NOW.getTime() - 1) })
      .where(eq(t.jobs.id, 3));
  if (step === "profile: bob, empty") {
    const profile = {
      email: "ada@bewerbung.example",
      phone: "+49 221 123",
      website: "https://ada.example",
      street: "Hauptstr. 1",
      postalCode: "50667",
      city: "Köln",
      country: "Deutschland",
      cvPath: "cvs/1/lebenslauf.pdf",
      skills: ["Python", "SQL", "R", "Power BI"],
      excludedKeywords: ["Vertrieb", "Senior"],
      wantedJobTypes: ["Werkstudent"],
      wantedFields: ["Data Science"],
      writingStyle: "knapp",
      writingNotes: "Kein Konjunktiv.",
    };
    const [row] = await db
      .insert(t.profiles)
      .values({ userId: ada.id, ...profile })
      .onConflictDoUpdate({ target: t.profiles.userId, set: profile })
      .returning();
    await db.insert(t.experiences).values([
      {
        profileId: row!.id,
        title: "Werkstudentin",
        company: "ACME",
        location: "Köln",
        start: "2024-03-01",
        end: "2025-02-28",
        description: "Daten\naufbereitet",
      },
      { profileId: row!.id, title: "Praktikum", company: "Beta", start: "2025-04-01" },
    ]);
    await db.insert(t.educations).values([
      {
        profileId: row!.id,
        institution: "Uni Köln",
        degree: "B.Sc. Informatik",
        location: "Köln",
        start: "2021-10-01",
        end: "2024-09-30",
        description: "Schwerpunkt Statistik",
      },
      { profileId: row!.id, institution: "Gymnasium", description: "Abitur" },
    ]);
  }
  if (step === "preferences: PATCH not allowed")
    await db
      .update(t.profiles)
      .set({ excludedKeywords: ["Vertrieb", "Senior"], listingFilterMode: "mute" })
      .where(eq(t.profiles.userId, ada.id));
  if (step === "feedback: GET not allowed") {
    const votes = await db
      .select({ id: t.listingFeedback.id })
      .from(t.listingFeedback)
      .orderBy(asc(t.listingFeedback.id));
    for (const [index, vote] of votes.entries())
      await db
        .update(t.listingFeedback)
        .set({ updatedAt: new Date(NOW.getTime() - (index + 1) * 60_000) })
        .where(eq(t.listingFeedback.id, vote.id));
  }
  if (step === "preview: not a list")
    await db.update(t.profiles).set({ aiMatching: false }).where(eq(t.profiles.userId, ada.id));
  if (step === "rank: AI matching off")
    await db.update(t.profiles).set({ aiMatching: true }).where(eq(t.profiles.userId, ada.id));
  if (step === "fill: no AI")
    await db
      .insert(t.llmSettings)
      .values({ userId: ada.id, provider: "mistral", model: "m", apiKey: encryptSecret("k") });
}

beforeEach(() => {
  process.env.APP_SITE_URL = "https://app.example.com";
  // Recorded with the rate limits off; tests/rate-limits.test.ts covers them.
  process.env.RATELIMIT_ENABLED = "0";
  fake = useFakeModel();
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
  removeFakeModel();
  delete process.env.APP_SITE_URL;
  delete process.env.RATELIMIT_ENABLED;
});

afterAll(async () => {
  await stopBoss({ graceful: false });
});

describe("public API contract", () => {
  it("answers every recorded case like the old app", async () => {
    ada = await createUser({ email: "ada@example.org", firstName: "Ada", lastName: "Lovelace" });
    await createUser({ email: "bob@example.org", firstName: "Bob" });
    await createUser({ email: "gone@example.org", isActive: false });
    for (const [userId, key] of [
      [1, "tok-ada"],
      [2, "tok-bob"],
      [3, "tok-gone"],
    ] as const)
      await db.insert(t.apiTokens).values({ userId, name: "Test", keyHash: hashTokenKey(key), hint: key.slice(-4) });
    // The old fake LLM's queue, in order.
    fake
      .answer({
        items: [
          { id: "a", fit: "passt", reason: "Python und SQL wie gewünscht." },
          { id: "b", fit: "nein", reason: "Vertrieb ist ausgeschlossen." },
          { id: "zz", fit: "passt", reason: "erfunden" },
        ],
      })
      .fail(new Error("provider down"))
      .answer({
        suggestions: [
          "Sales",
          "vertrieb",
          "Außendienst",
          " Key  Account ",
          "sales",
          "x".repeat(81),
          "",
          "Kundenberatung",
          "Verkauf",
          "Vertriebsinnendienst",
          "Akquise",
          "Callcenter",
        ],
      })
      .answer({ suggestions: Array.from({ length: 13 }, (_, n) => `w${n}`) })
      .answer({ suggestions: Array.from({ length: 12 }, (_, n) => `Begriff ${n}`) })
      .fail(new Error("provider down"))
      .answer({
        answers: [
          { id: 0, value: "Weil ich Daten liebe. [[NAME]]" },
          { id: 1, value: "Vielleicht" },
          { id: 2, value: "abcdef" },
          { id: 99, value: "?" },
          { id: 3, value: " " },
          { id: 4, value: "[[EMAIL]]" },
          { id: 5, value: "[[ADRESSE]]" },
        ],
      })
      .answer({ answers: [{ id: 1, value: "Nein" }] })
      .fail(new Error("provider down"));
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});

    for (const c of recorded.cases as unknown as Case[]) {
      const response = await call(c);
      if (REMOVED.has(c.name)) {
        expect.soft([response.status, response.headers.get("Deprecation")], c.name).toEqual([404, null]);
        await oldData(c.name);
        continue;
      }
      expect.soft(response.status, c.name).toBe(c.status);
      if (!ONLY_STATUS.has(c.name)) {
        for (const name of COMPARED) {
          if (PAGES.has(c.name) && !["Link", "X-Frame-Options"].includes(name)) continue;
          expect.soft(response.headers.get(name), `${c.name}: ${name}`).toBe(c.responseHeaders[name] ?? null);
        }
        const text = await response.text();
        if (REWORDED.has(c.name)) expect.soft(text).toMatchSnapshot(c.name);
        else if (!c.skipBody) expect.soft(mask(text, c.name), c.name).toBe(mask(c.response, c.name));
      }
      await oldData(c.name);
    }

    // The prompts the model got, word for word.
    expect.soft(fake.calls.map((call) => call.prompt)).toEqual(recorded.prompts.map((p) => p.prompt));

    // What the old app had stored at the end.
    const jobs = await db.select().from(t.jobs).orderBy(asc(t.jobs.id));
    expect
      .soft(
        jobs.map((j) => ({
          id: j.id,
          owner: j.ownerId,
          status: j.status,
          title: j.title,
          company: j.company,
          application_date: j.applicationDate,
          interview_date: j.interviewDate,
          closed_date: j.closedDate,
          closed_from: j.closedFrom,
        })),
      )
      .toEqual(recorded.state.jobs);
    const feedback = await db.select().from(t.listingFeedback).orderBy(asc(t.listingFeedback.id));
    expect
      .soft(feedback.map((f) => ({ canonical_url: f.canonicalUrl, title: f.title, vote: f.vote })))
      .toEqual(recorded.state.feedback);
    const [profile] = await db.select().from(t.profiles).where(eq(t.profiles.userId, ada.id));
    expect
      .soft({ excluded_keywords: profile!.excludedKeywords, listing_filter_mode: profile!.listingFilterMode })
      .toEqual(recorded.state.profile);
    const snapshots = await db.select().from(t.jobSnapshots).orderBy(asc(t.jobSnapshots.id));
    expect
      .soft(
        snapshots.map((s) => ({
          job: s.jobId,
          source: s.source,
          page_title: s.pageTitle,
          raw_text: s.rawText,
          source_url: s.sourceUrl,
          structured_data: s.structuredData,
          captured_at: s.capturedAt.toISOString(),
        })),
      )
      .toEqual(recorded.state.snapshots.map((s) => ({ ...s, captured_at: new Date(s.captured_at).toISOString() })));
    expect.soft(await db.$count(t.notes)).toBe(recorded.state.notes);
  });
});

describe("discovery", () => {
  it("lists the skill with the digest of the document served", async () => {
    const skill = await (
      await call({
        method: "GET",
        path: "/.well-known/agent-skills/jobklick-jobs/SKILL.md",
        body: null,
        raw: null,
        contentType: "",
        headers: {},
        who: "plain",
      })
    ).text();
    const index = (await (
      await call({
        method: "GET",
        path: "/.well-known/agent-skills/index.json",
        body: null,
        raw: null,
        contentType: "",
        headers: {},
        who: "plain",
      })
    ).json()) as {
      skills: { digest: string }[];
    };
    expect(index.skills[0]!.digest).toBe(`sha256:${createHash("sha256").update(skill).digest("hex")}`);
  });

  it("follows APP_SITE_URL", async () => {
    process.env.APP_SITE_URL = "https://jobs.example.org";
    const response = await call({
      method: "GET",
      path: "/robots.txt",
      body: null,
      raw: null,
      contentType: "",
      headers: {},
      who: "plain",
    });
    expect(await response.text()).toContain("Sitemap: https://jobs.example.org/sitemap.xml\n");
  });
});

describe("the /docs/api page", () => {
  it("shows the Markdown documentation and where to connect", async () => {
    const { load } = await import("../src/routes/(public)/docs/api/+page.server.ts");
    const recordedCase = (recorded.cases as unknown as Case[]).find((c) => c.name === "discovery: docs/api.md")!;
    const markdown = await (await call(recordedCase)).text();
    expect(load({ url: new URL("https://app.example.com/docs/api") } as never)).toEqual({
      documentation: markdown,
      canonicalUrl: "https://app.example.com/docs/api",
      mcpUrl: "https://app.example.com/mcp",
      apiUrl: "https://app.example.com/api/v1/",
    });
  });
});

describe("JSON parse errors", () => {
  // The messages for broken JSON are part of the contract.
  it.each([
    ["", "Expecting value: line 1 column 1 (char 0)"],
    ["{", "Expecting property name enclosed in double quotes: line 1 column 2 (char 1)"],
    ['{"a" 1}', "Expecting ':' delimiter: line 1 column 6 (char 5)"],
    ['{"a": 1 "b": 2}', "Expecting ',' delimiter: line 1 column 9 (char 8)"],
    ["[1, 2", "Expecting ',' delimiter: line 1 column 6 (char 5)"],
    ['{"a": 1}\n x', "Extra data: line 2 column 2 (char 10)"],
    ['"abc', "Unterminated string starting at: line 1 column 1 (char 0)"],
    ['{"a": tru}', "Expecting value: line 1 column 7 (char 6)"],
    ['["\\x"]', "Invalid \\escape: line 1 column 3 (char 2)"],
    ['["\\u12"]', "Invalid \\uXXXX escape: line 1 column 4 (char 3)"],
    ["[1,]", "Expecting value: line 1 column 4 (char 3)"],
    ['{"a":1,}', "Expecting property name enclosed in double quotes: line 1 column 8 (char 7)"],
    ['"a\tb"', "Invalid control character at: line 1 column 3 (char 2)"],
    ["\ufeff{}", "Unexpected UTF-8 BOM (decode using utf-8-sig): line 1 column 1 (char 0)"],
  ])("%j", (text, message) => {
    expect(pyJsonError(text)).toBe(`JSON parse error - ${message}`);
  });

  it("accepts valid JSON", () => {
    expect(pyJsonError(' {"a": [1, -2.5e3, true, null, "\\u00e4"]} ')).toBeNull();
  });
});
