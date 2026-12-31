// The MCP tools on new jobs beyond the old recordings (tests/mcp.test.ts): find_jobs' remote filter and one hit per
// link, and read_listing, which must load only links the app showed the user.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../src/lib/server/context.ts";
import { suggestions } from "../src/lib/server/db/schema/index.ts";
import { READS_PER_MINUTE } from "../src/lib/server/features/mcp/finder.ts";
import { callTool } from "../src/lib/server/features/mcp/server.ts";
import { fetchSettings } from "../src/lib/server/features/jobs/tasks.ts";
import { resetRateLimits } from "../src/lib/server/http/rate-limit.ts";
import { jobdataClient } from "../src/lib/server/integrations/jobdata.ts";
import { createUser, ctxFor, useCleanDatabase } from "./db.ts";

useCleanDatabase();

const AD = "Wir suchen Verstärkung im Labor. Du bringst Python und Erfahrung mit MEA-Daten mit.";
const LD = { "@type": "JobPosting", title: "Data Scientist", description: `<p>${AD}</p>`, validThrough: "2027-01-31" };
const pages: Record<string, [number, string]> = {
  "/ad": [200, `<title>Data Scientist</title><nav>Menü</nav><main><h1>Data Scientist</h1><p>${AD}</p></main>`],
  // The text appears only with JavaScript; the structured data has it.
  "/script": [200, `<main>Lädt …</main><script type="application/ld+json">${JSON.stringify(LD)}</script>`],
  "/gone": [410, ""],
};
let server: http.Server;
let loaded: string[] = [];
let asked: URL[] = [];
let ctx: Ctx;
const realFetch = jobdataClient.fetch;

const hit = (path: string, n = 0) => ({
  id: String(n),
  title: `Stelle ${n}`,
  company_name: "ACME",
  location_text: "Tübingen",
  canonical_url: `http://jobs.example${path}`,
  posted_at: null,
  snippet: "Wir suchen",
});
const call = async (name: string, args: Record<string, unknown>) => {
  const { structuredContent, content, isError } = await callTool(ctx, name, args);
  return { data: structuredContent as Record<string, any>, text: (content[0] as { text: string }).text, isError };
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    loaded.push(req.url!);
    const [status, body] = pages[req.url!] ?? [404, ""];
    res.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  fetchSettings.options = { port, resolve: async () => ["127.0.0.1"], isAllowed: () => true };
});
afterAll(async () => {
  fetchSettings.options = {};
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
beforeEach(async () => {
  await resetRateLimits();
  process.env.JOBDATA_URL = process.env.PUBLIC_SITE_URL = "https://data.example";
  process.env.JOBDATA_API_KEY = "jobs_test";
  [loaded, asked] = [[], []];
  ctx = ctxFor(await createUser());
  jobdataClient.fetch = (async (url: string | URL) => {
    asked.push(new URL(String(url)));
    const results = [hit("/ad"), hit("/script", 1), hit("/ad?utm_source=board", 2), hit("/gone", 3)];
    return new Response(JSON.stringify({ results, page: 1, has_more: false, candidate_count: 4 }));
  }) as typeof fetch;
});
afterEach(() => {
  jobdataClient.fetch = realFetch;
  delete process.env.JOBDATA_URL;
  delete process.env.PUBLIC_SITE_URL;
  delete process.env.JOBDATA_API_KEY;
});

describe("find_jobs", () => {
  it("shows an ad listed twice once, and pages on behind it", async () => {
    const urls = (data: Record<string, any>) => data.results.map((r: { url: string }) => new URL(r.url).pathname);
    const first = await call("find_jobs", { limit: 3 });
    expect(urls(first.data)).toEqual(["/ad", "/script"]);
    expect(first.data.next_offset).toBe(3);
    expect(urls((await call("find_jobs", { limit: 3, offset: 3 })).data)).toEqual(["/gone"]);
  });

  it("asks for remote jobs only when told to", async () => {
    await call("find_jobs", { location: "Tübingen", include_remote: true });
    await call("find_jobs", { location: "Tübingen", include_remote: false });
    expect(asked.map((url) => url.searchParams.get("include_remote_anywhere"))).toEqual(["true", null]);
  });
});

describe("read_listing", () => {
  it("loads only links the app showed this user, in their canonical form", async () => {
    const url = "http://jobs.example/ad";
    expect(await call("read_listing", { url })).toMatchObject({ isError: true });
    expect(loaded).toEqual([]);
    await call("find_jobs", {});
    // Data appended by a prompt injection never leaves the app.
    const { data } = await call("read_listing", { url: `${url}?utm_source=secret#x` });
    expect(data.text).toContain(AD);
    expect(loaded).toEqual(["/ad"]);
    expect((await call("read_listing", { url: `${url}?note=secret` })).isError).toBe(true);
    ctx = ctxFor(await createUser());
    expect((await call("read_listing", { url })).isError).toBe(true);
    expect(loaded).toEqual(["/ad"]);
  });

  it("reads a search agent's suggestion, and the structured data where the page has no text", async () => {
    const suggestion = { jobdataId: "00000000-0000-0000-0000-000000000001", title: "Data Scientist" };
    await ctx.db.insert(suggestions).values({ ...suggestion, ownerId: ctx.user.id, url: "http://jobs.example/script" });
    const { data } = await call("read_listing", { url: "http://jobs.example/script" });
    expect(data).toMatchObject({ title: "Data Scientist", text: AD, valid_through: "2027-01-31" });
  });

  it("fences the ad, names a closed one, and is limited per minute", async () => {
    await call("find_jobs", {});
    expect((await call("read_listing", { url: "http://jobs.example/ad" })).text).not.toContain("MEA-Daten");
    expect((await call("read_listing", { url: "http://jobs.example/gone" })).text).toContain("nicht mehr online");
    for (let i = 2; i < READS_PER_MINUTE; i++) await call("read_listing", { url: "http://jobs.example/ad" });
    expect((await call("read_listing", { url: "http://jobs.example/ad" })).text).toContain("Zu viele Anzeigen");
  });
});
