// Entdecken through its page (load and actions): search, take, dismiss, restore, paging, refining and the saved
// searches with their agent sync. The job database and the job agent are fakes behind their clients'
// `fetch`; the AI is the fake model.
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { encryptSecret } from "../src/lib/server/ai/crypto.ts";
import { removeFakeModel, useFakeModel, type FakeModel } from "../src/lib/server/ai/fake.ts";
import * as t from "../src/lib/server/db/schema/index.ts";
import {
  MORE_FAILED,
  SEARCH_BUSY,
  SEARCH_FAILED,
  SEARCH_NO_AI_ANSWER,
  SEARCH_REFUSED,
  SEARCH_SLOW,
  searchFailure,
} from "../src/lib/server/features/finder/commands.ts";
import {
  adText,
  keepAdText,
  openSuggestion,
  removeGone,
  saveGlance,
} from "../src/lib/server/features/finder/glance.ts";
import { fetchSettings, fetchTask, parseTask } from "../src/lib/server/features/jobs/tasks.ts";
import { agentClient } from "../src/lib/server/integrations/agent.ts";
import { clearCatalog, jobdataClient } from "../src/lib/server/integrations/jobdata.ts";
import { drain, stopBoss } from "../src/lib/server/queue/boss.ts";
import { actions, load } from "../src/routes/(app)/entdecken/+page.server.ts";
import { createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

type User = Awaited<ReturnType<typeof createUser>>;
type Hit = Record<string, unknown>;

const ENV = {
  JOBDATA_URL: "https://data.example",
  PUBLIC_SITE_URL: "https://data.example",
  JOBDATA_API_KEY: "jobs_test",
  AGENT_URL: "https://agent.example",
  AGENT_SECRET: "agent-secret",
  SHARED_LLM_FREE_TOKENS: "100000",
};
const saved = Object.fromEntries(Object.keys(ENV).map((name) => [name, process.env[name]]));
const realJobdata = jobdataClient.fetch;
const realAgent = agentClient.fetch;
let fake: FakeModel;

beforeEach(() => {
  Object.assign(process.env, ENV);
  clearCatalog();
  fake = useFakeModel();
  // A saved suggestion's listing fetch goes nowhere (a closed local port).
  fetchSettings.options = { port: 9, resolve: async () => ["127.0.0.1"], isAllowed: () => true };
  jobdataClient.fetch = () => Promise.reject(new Error("no job database in this test"));
  agentClient.fetch = () => Promise.reject(new Error("no job agent in this test"));
});
afterEach(async () => {
  await drain(fetchTask, parseTask);
  removeFakeModel();
  jobdataClient.fetch = realJobdata;
  agentClient.fetch = realAgent;
  fetchSettings.options = {};
  for (const [name, value] of Object.entries(saved))
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
});
afterAll(() => stopBoss({ graceful: false }));

const hit = (n: number, url?: string): Hit => ({
  id: `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`,
  title: `Job ${n}`,
  company_name: "ACME",
  location_text: "Berlin",
  canonical_url: url ?? `https://jobs.example/${n}`,
  snippet: "…",
});

/** The job database: the attribute catalogue, and `pages` of hits ({page: hits}) for its search. */
function jobdata(pages: Record<number, Hit[]> | Hit[], total?: number) {
  const byPage = Array.isArray(pages) ? { 1: pages } : pages;
  const count = total ?? Object.values(byPage).flat().length;
  const sent: string[] = [];
  jobdataClient.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/api/v1/attributes"))
      return Response.json([{ code: "flex.homeoffice", group: "flexibility", label: "Mit Homeoffice" }]);
    sent.push(url);
    const page = Number(new URL(url).searchParams.get("page") ?? 1);
    return Response.json({
      results: byPage[page] ?? [],
      page,
      has_more: page < Object.keys(byPage).length,
      candidate_count: count,
    });
  };
  return sent;
}

class AgentAnswer {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {}
}

/** The job agent: its answers in call order (the last one repeats); an AgentAnswer is an HTTP error, an Error fails. */
function agent(...answers: unknown[]) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  agentClient.fetch = async (input, init) => {
    calls.push({
      method: init?.method ?? "GET",
      url: String(input),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    if (answer instanceof Error) throw answer;
    if (answer instanceof AgentAnswer) return new Response(answer.body, { status: answer.status });
    return Response.json(answer);
  };
  return calls;
}

const LIMIT = new AgentAnswer(400, '{"detail": "at most 5 watches per owner"}');

/** A complete answer of the AI's query builder (the schema wants every field): `fields` on top of "nothing set". */
const aiQuery = (fields: Record<string, unknown>) => ({
  reason: "",
  question: "",
  q: "",
  location: "",
  radius_km: 25,
  more_places: [],
  excluded_places: [],
  regions: [],
  excluded_regions: [],
  countries: [],
  include_remote_anywhere: false,
  required_text: [],
  excluded_text: [],
  companies: [],
  excluded_companies: [],
  offer_types: [],
  remote_modes: [],
  employment_types: [],
  entry_level: false,
  posted_days: null,
  seen_days: null,
  salary_known: false,
  exclude_staffing: false,
  attributes: [],
  attributes_absent: [],
  sort: "relevance",
  ...fields,
});

async function sharedModel() {
  const values = { provider: "mistral", model: "shared", apiKey: encryptSecret("k") };
  const updated = await db.update(t.llmSettings).set(values).where(isNull(t.llmSettings.userId)).returning();
  if (!updated.length) await db.insert(t.llmSettings).values(values);
}

async function noAi() {
  await db.delete(t.llmSettings);
}

async function finderUser(profile: Partial<typeof t.profiles.$inferInsert> = {}) {
  const user = await createUser();
  await db.insert(t.profiles).values({ userId: user.id, ...profile });
  return user;
}

function event(user: User, name: string, fields: Record<string, unknown>) {
  const url = new URL(`http://app.test/entdecken?/${name}`);
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(fields))
    body.set(key, typeof value === "string" ? value : JSON.stringify(value));
  return {
    request: new Request(url, { method: "POST", body }),
    url,
    locals: { user: ctxFor(user).user, session: null },
  } as never;
}

type Failure = { status: number; data: { errors: Record<string, string[]> } };
// oxlint-disable-next-line typescript/no-explicit-any -- each action answers its own shape
type Answer = any;

/** Posts the page's action `name`; answers its data, or `{failure}` for a refusal. */
async function post(user: User, name: keyof typeof actions, fields: Record<string, unknown> = {}): Promise<Answer> {
  const result = (await actions[name](event(user, name, fields))) as Answer;
  if (result && typeof result === "object" && "status" in result && "data" in result)
    return { failure: result as Failure };
  return result;
}

const errorsOf = (answer: Answer) => (answer.failure as Failure).data.errors;

async function page(user: User) {
  const url = new URL("http://app.test/entdecken");
  const data = await load({ url, locals: { user: ctxFor(user).user }, depends: () => {} } as never);
  return data.content;
}

const openTitles = async (user: User) => (await page(user)).suggestions.map((s) => s.title).sort();

describe("searching", () => {
  it("searches, takes and dismisses (FinderTests.test_search_take_dismiss)", async () => {
    await sharedModel();
    const user = await finderUser({ excludedKeywords: ["Consulting"] });
    await db.insert(t.jobs).values({
      ownerId: user.id,
      url: "https://jobs.example/3",
      canonicalUrl: "https://jobs.example/3",
    });
    fake.answer(
      aiQuery({
        reason: "Werkstudent als Angebotsart, Berlin als Ort.",
        q: "Python",
        location: "Berlin",
        radius_km: 25,
        offer_types: ["werkstudent"],
        remote_modes: [],
        excluded_text: [],
        entry_level: false,
        more_places: [{ name: "Potsdam", radius_km: 10 }],
        countries: ["de", "Deutschland"],
        attributes: ["flex.homeoffice", "made.up"],
        exclude_staffing: true,
        posted_days: null,
        excluded_companies: ["Siemens"],
        excluded_places: [{ name: "Siemens", radius_km: 25 }],
        question: "",
      }),
    );
    const sent = jobdata([hit(1), hit(2), hit(3)]);
    const answer = await post(user, "search", { wish: "Werkstudent Python" });
    expect(answer.op).toBe("search");
    expect(fake.calls[0]!.prompt).toContain("Werkstudent Python");
    // The user sees what was sent and why, readable.
    expect(answer.search.reason).toBe("Werkstudent als Angebotsart, Berlin als Ort.");
    const rows = Object.fromEntries(answer.search.filters.map((row: Answer) => [row.label, row.value]));
    expect(rows["Auch in"]).toBe("Potsdam (10 km)");
    expect(rows["Mit Merkmal"]).toBe("Mit Homeoffice");
    expect(rows["Ohne Zeitarbeit"]).toBe("ja");
    expect(rows["Nicht in"]).toBeUndefined(); // the employer isn't sent as a place
    expect(rows.Angebotsart).toBe("Werkstudent");
    const url = sent[0]!;
    // The AI's answer is cleaned before the job database sees it; profile exclusions go in code, title only.
    for (const part of [
      "offer_types=werkstudent",
      "locations=Potsdam",
      "location_radii=10",
      "countries=DE",
      "attributes=flex.homeoffice",
      "exclude_staffing=true",
      "excluded_text=Consulting",
      "excluded_text=Consultant",
      "excluded_text=Beratung",
      "text_scope=title",
    ])
      expect(url).toContain(part);
    for (const part of ["made.up", "Deutschland", "entry_level", "posted_days", "remote_modes"])
      expect(url).not.toContain(part);
    expect(answer.notice).toBe(
      "3 Treffer, 2 neu zum Auswählen. 1 der besten kennst du schon: offen zum Auswählen, gespeichert oder unter „Verworfen“.",
    );
    // The already saved job 3 is skipped.
    expect(await openTitles(user)).toEqual(["Job 1", "Job 2"]);
    const [one, two] = (await page(user)).suggestions.sort((a, b) => a.title.localeCompare(b.title));

    // Discarding first, the reason after (optional); it's kept and the next AI search reads it.
    expect(errorsOf(await post(user, "reason", { id: String(two!.id), reason: "Zu weit weg" }))).toBeTruthy();
    expect(await post(user, "dismiss", { id: String(two!.id) })).toEqual({ op: "dismiss" });
    expect(await post(user, "reason", { id: String(two!.id), reason: "Zu weit weg" })).toEqual({ op: "reason" });
    const taken = await post(user, "take", { id: String(one!.id) });
    expect(taken.notice).toBe("Zu deinen Bewerbungen hinzugefügt.");
    expect((await page(user)).suggestions).toEqual([]);
    const [job] = await db.select().from(t.jobs).where(eq(t.jobs.canonicalUrl, "https://jobs.example/1"));
    expect([job!.title, job!.status, job!.id]).toEqual(["Job 1", "NEW", taken.jobId]);

    fake.answer(aiQuery({ q: "Python", question: "" }));
    jobdata([]);
    await post(user, "search", { wish: "Python" });
    expect(fake.calls[1]!.prompt).toContain("not-wanted: - Job 2 (ACME, Berlin): Zu weit weg");

    // Without AI the words are the query; neither the taken nor the dismissed job comes back.
    await noAi();
    const again = jobdata([hit(1), hit(2)]);
    await post(user, "search", { wish: "Python" });
    expect(again[0]).toContain("q=Python");
    expect((await page(user)).suggestions).toEqual([]);
  });

  it("drops only the places when the job database refuses one", async () => {
    await sharedModel();
    const user = await finderUser();
    fake.answer(
      aiQuery({ q: "Buchhaltung", location: "Neustadt", offer_types: ["job"], employment_types: ["part_time"] }),
    );
    const sent: string[] = [];
    jobdataClient.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/attributes")) return Response.json([]);
      sent.push(url);
      if (url.includes("location=")) return Response.json({ detail: "Ort nicht eindeutig" }, { status: 422 });
      return Response.json({ results: [hit(1)], candidate_count: 1 });
    };
    const answer = await post(user, "search", { wish: "Buchhaltung Teilzeit in Neustadt" });
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain("employment_types=part_time");
    expect(answer.search.refused).toBe("Ort nicht eindeutig");
    expect(answer.search.refineUrl.split("?")[1]).not.toContain("location");
  });

  it("reads past known hits within the page", async () => {
    await sharedModel();
    const user = await finderUser();
    await db.insert(t.suggestions).values({
      ownerId: user.id,
      jobdataId: hit(1).id as string,
      title: "Job 1",
      url: "https://jobs.example/1",
    });
    fake.answer(aiQuery({ q: "x", question: "" }));
    const hits = Array.from({ length: 28 }, (_, i) => hit(i + 1));
    jobdata(hits);
    const answer = await post(user, "search", { wish: "x" });
    // The known Job 1 doesn't use up a place: 25 new ones (2–26), then reading stops.
    expect((await page(user)).suggestions).toHaveLength(26);
    expect(answer.notice).toBe(
      "28 Treffer, 25 neu zum Auswählen. 1 der besten kennst du schon: offen zum Auswählen, gespeichert oder unter „Verworfen“.",
    );
    expect(answer.search.offset).toBe(26);
  });

  it("runs a search from the job database's website as it is", async () => {
    const user = await finderUser();
    const sent = jobdata([hit(1)]);
    const answer = await post(user, "search", {
      filters: "q=Python&locations=Reutlingen&location_radii=10&remote_modes=remote&page=3&selected=x&evil=1",
    });
    expect(fake.calls).toEqual([]);
    for (const part of ["q=Python", "locations=Reutlingen", "location_radii=10", "remote_modes=remote"])
      expect(sent[0]).toContain(part);
    for (const part of ["page=", "selected=", "evil="]) expect(sent[0]).not.toContain(part);
    const rows = Object.fromEntries(answer.search.filters.map((row: Answer) => [row.label, row.value]));
    expect(rows["Auch in"]).toBe("Reutlingen (10 km)");
    expect(answer.search.refineUrl.startsWith("https://data.example/?q=Python&")).toBe(true);
  });

  it("skips hits without a web link and keeps their publication date", async () => {
    await sharedModel();
    const user = await finderUser();
    fake.answer(aiQuery({ q: "x", question: "" }));
    jobdata([hit(1, "javascript:alert(1)"), { ...hit(2), posted_at: "2026-11-30T08:00:00Z" }, hit(3)]);
    await post(user, "search", { wish: "x" });
    const rows = (await page(user)).suggestions;
    expect(rows.map((s) => [s.title, s.postedAt?.toISOString() ?? null]).sort()).toEqual([
      ["Job 2", "2026-11-30T08:00:00.000Z"],
      ["Job 3", null],
    ]);
  });

  it("answers its failures as messages", async () => {
    const user = await finderUser();
    await noAi();
    jobdata([]);
    expect(errorsOf(await post(user, "search", { wish: "" }))).toEqual({
      wish: ["Beschreibe, was du suchst. Ohne KI-Zugang braucht die Suche einen Suchtext."],
    });
    await sharedModel();
    delete process.env.JOBDATA_API_KEY;
    fake.answer(aiQuery({ q: "x", question: "" }));
    expect(errorsOf(await post(user, "search", { wish: "x" })).wish![0]).toContain("gestört");
    const other = await finderUser();
    const [theirs] = await db
      .insert(t.suggestions)
      .values({ ownerId: other.id, jobdataId: hit(1).id as string, title: "T", url: "https://x.example/1" })
      .returning();
    expect(errorsOf(await post(user, "take", { id: String(theirs!.id) }))).toEqual({
      __all__: ["Diese Stelle ist schon erledigt."],
    });
  });

  it("says why a search failed", async () => {
    const user = await finderUser();
    const failed = async (run: () => Response) => {
      jobdataClient.fetch = async (input) => (String(input).endsWith("/attributes") ? Response.json([]) : run());
      const [message] = errorsOf(await post(user, "search", { filters: "q=Python" })).wish!;
      const more = errorsOf(await post(user, "more", { query: { q: "Python" }, offset: 0 })).__all__!;
      return [message, more[0]];
    };
    const slow = () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    };
    const status = (code: number) => () => new Response("{}", { status: code });
    expect(await failed(slow)).toEqual([SEARCH_SLOW, SEARCH_SLOW]);
    expect(await failed(status(503))).toEqual([SEARCH_BUSY, SEARCH_BUSY]);
    expect(await failed(status(429))).toEqual([SEARCH_BUSY, SEARCH_BUSY]);
    expect(await failed(status(422))).toEqual([SEARCH_REFUSED, SEARCH_REFUSED]);
    expect(await failed(status(500))).toEqual([SEARCH_FAILED, MORE_FAILED]);
    const ai = (fields: object) => searchFailure(Object.assign(new Error("private"), fields));
    expect(ai({ name: "AI_NoObjectGeneratedError" })).toBe(SEARCH_NO_AI_ANSWER);
    expect(ai({ name: "AI_APICallError", statusCode: 429 })).toContain("Limit des KI-Anbieters");
  });

  it("puts the hand-set filters over the AI's and keeps them for a reload", async () => {
    await sharedModel();
    const user = await finderUser({ city: "Köln" });
    const hand = { remote_modes: ["remote"], offer_types: ["werkstudent"], commute: "45", min_fit: 5 };
    fake.answer(
      aiQuery({
        reason: "Python als Suchtext.",
        question: "Sollen auch Promotionsstellen dabei sein?",
        q: "Python",
        location: "Köln",
        radius_km: 25,
        remote_modes: ["onsite"],
      }),
    );
    const sent = jobdata([]);
    const answer = await post(user, "search", { wish: "Python vor Ort", hand });
    for (const part of ["remote_modes=remote", "offer_types=werkstudent", "radius_km=35"])
      expect(sent[0]).toContain(part);
    expect(sent[0]).not.toContain("onsite");
    expect([answer.search.ai, answer.search.question, answer.search.hand]).toEqual([
      true,
      "Sollen auch Promotionsstellen dabei sein?",
      hand,
    ]);
    const chips = Object.fromEntries(answer.search.filters.map((row: Answer) => [row.value, row.hand]));
    expect(chips).toMatchObject({
      Python: false,
      Remote: true,
      Werkstudent: true,
      "bis 45 Min.": true,
      "ab 5/8": true,
    });
    expect(chips["35"]).toBeUndefined();
    expect((await page(user)).lastSearch?.hand).toEqual(hand);
  });
});

describe("the suggestions", () => {
  async function suggestionsOf(user: User, n: number) {
    return db
      .insert(t.suggestions)
      .values(
        Array.from({ length: n }, (_, i) => ({
          ownerId: user.id,
          jobdataId: hit(i + 1).id as string,
          title: `Job ${i + 1}`,
          url: `https://x.example/${i + 1}`,
        })),
      )
      .returning();
  }

  it("saves one with the note typed on its card", async () => {
    const user = await finderUser();
    const [s] = await suggestionsOf(user, 1);
    const answer = await post(user, "take", { id: String(s!.id), note: "  Klingt spannend, Gehalt fragen  " });
    const notes = await db.select({ text: t.notes.text }).from(t.notes).where(eq(t.notes.jobId, answer.jobId));
    expect(notes).toEqual([{ text: "Klingt spannend, Gehalt fragen" }]);
    expect(errorsOf(await post(user, "take", { id: String(s!.id) }))).toEqual({
      __all__: ["Diese Stelle ist schon erledigt."],
    });
  });

  it("restores dismissed ones and resets them (FinderTests.test_restore_and_reset_dismissed)", async () => {
    const user = await finderUser();
    const mine = await suggestionsOf(user, 2);
    for (const s of mine) await post(user, "dismiss", { id: String(s.id) });
    const other = await finderUser();
    const [theirs] = await suggestionsOf(other, 1);
    let data = await page(user);
    expect([data.suggestions, data.dismissedCount, data.dismissed.length]).toEqual([[], 2, 2]);
    expect(await post(user, "restore", { id: String(data.dismissed[0]!.id) })).toEqual({
      op: "restore",
      notice: "Wieder zum Auswählen.",
    });
    data = await page(user);
    expect([data.suggestions.length, data.dismissedCount]).toEqual([1, 1]);
    expect(errorsOf(await post(user, "restore", { id: String(theirs!.id) }))).toBeTruthy();
    expect(errorsOf(await post(user, "dismiss", { id: String(theirs!.id) }))).toBeTruthy();
    // Reset forgets the remaining dismissed one (only the user's own); open ones stay.
    await db.update(t.suggestions).set({ dismissedAt: new Date() }).where(eq(t.suggestions.id, theirs!.id));
    expect((await post(user, "reset")).notice).toBe("Verworfene zurückgesetzt. Neue Suchen finden sie wieder.");
    data = await page(user);
    expect([data.suggestions.length, data.dismissedCount]).toEqual([1, 0]);
    expect(await db.select().from(t.suggestions).where(eq(t.suggestions.id, theirs!.id))).toHaveLength(1);
  });
});

describe("the glance helpers", () => {
  it("keeps the ad's text, only grounded passages, and removes a gone ad", async () => {
    const user = await finderUser({ skills: ["Python"] });
    const [s] = await db
      .insert(t.suggestions)
      .values({ ownerId: user.id, jobdataId: hit(1).id as string, title: "Job 1", url: "https://x.example/1" })
      .returning();
    expect((await openSuggestion(ctxFor(user), s!.id))?.id).toBe(s!.id);
    const text = adText("  Du baust   Modelle mit\nPython und Docker.  ");
    expect(text).toBe("Du baust Modelle mit Python und Docker.");
    await keepAdText(db, s!.id, text);
    const glance = await saveGlance(
      db,
      s!.id,
      { role: " Data Science ", key_passages: ["modelle mit python", "erfunden"] },
      text,
    );
    expect(glance).toEqual({ role: "Data Science", points: ["modelle mit python"] });
    const shown = (await page(user)).suggestions[0]!;
    expect([shown.glance, shown.check.source]).toEqual([glance, "ad"]);
    await removeGone(db, user.id, s!.id);
    expect(await openSuggestion(ctxFor(user), s!.id)).toBeNull();
  });
});

describe("paging and the kept search", () => {
  it("goes on where reading stopped, then turns the page and stops at the end", async () => {
    const user = await finderUser();
    const pageOne = Array.from({ length: 30 }, (_, i) => hit(i + 1));
    jobdata({ 1: pageOne }, 30);
    const data = await post(user, "search", { filters: "q=x" });
    expect([data.search.offset, data.search.matches]).toEqual([25, 30]);
    const more = await post(user, "more", { query: data.search.query, offset: "25" });
    expect(more).toEqual({ op: "more", notice: "5 weitere zum Auswählen.", offset: 100, matches: 30 });
    // The whole page read and no more pages: on behind the last one.
    expect((await page(user)).lastSearch?.offset).toBe(100);

    const asked = jobdata({ 1: [hit(31)], 2: [hit(32)] }, 2);
    const turned = await post(user, "more", { query: { q: "y", evil: "1" }, offset: "0" });
    expect(asked.map((url) => new URL(url).searchParams.get("page"))).toEqual(["1", "2"]);
    expect(asked[0]).not.toContain("evil");
    expect(turned.offset).toBe(200);
    expect(errorsOf(await post(user, "more", { query: "q=x", offset: "0" }))).toEqual({
      __all__: ["Erst suchen, dann weitere laden."],
    });
    // Another tab's search doesn't move the kept one on.
    expect((await page(user)).lastSearch?.query).toEqual(data.search.query);
  });

  it("keeps the last search for a reload; a chip change keeps the words", async () => {
    await sharedModel();
    const user = await finderUser();
    expect((await page(user)).lastSearch).toBeNull();
    fake.answer(aiQuery({ q: "x", question: "" }));
    jobdata([hit(1)]);
    const sent = (await post(user, "search", { wish: "Python" })).search;
    const last = (await page(user)).lastSearch!;
    expect([last.wish, last.query, last.matches, last.filters]).toEqual(["Python", sent.query, 1, sent.filters]);
    await post(user, "search", { filters: "q=y" });
    const changed = (await page(user)).lastSearch!;
    expect([changed.wish, changed.query.q]).toEqual(["Python", "y"]);
  });

  it("keeps the last search when a search fails", async () => {
    const user = await finderUser({ finderSearch: { wish: "alt", offset: 3 } });
    await noAi();
    jobdata([]);
    expect(errorsOf(await post(user, "refine", { wish: "x", refinements: ["remote"] })).wish).toBeTruthy();
    const [profile] = await db.select().from(t.profiles).where(eq(t.profiles.userId, user.id));
    expect(profile!.finderSearch).toEqual({ wish: "alt", offset: 3 });
  });

  it("refines with the AI only", async () => {
    await sharedModel();
    const user = await finderUser();
    fake.answer(aiQuery({ q: "Python remote", reason: "Remote ergänzt.", question: "" }));
    jobdata([hit(1)]);
    const data = await post(user, "refine", { wish: "Python", refinements: ["nur remote", " "] });
    expect(fake.calls[0]!.prompt).toContain("Python\nAußerdem: nur remote");
    expect(data.search.reason).toBe("Remote ergänzt.");
    expect(errorsOf(await post(user, "refine", { wish: "Python", refinements: [] }))).toEqual({
      wish: ["Schreib, was an der Suche anders sein soll."],
    });
    await noAi();
    expect(errorsOf(await post(user, "refine", { wish: "Python", refinements: ["nur remote"] })).wish).toHaveLength(1);
  });
});

describe("search agents", () => {
  const OLD = {
    id: 4,
    name: "Python Berlin",
    brief: "Python",
    query: "q=Python&location=Berlin",
    every_hours: 24,
    created_at: 1793900000.0,
    last_run: null,
    last_count: null,
    last_error: "",
  };
  const WATCH = { ...OLD, query: "q=Python" };

  it("saves, lists and deletes one (SearchAgentTests.test_save_run_delete)", async () => {
    const user = await finderUser();
    const watch = { ...WATCH, every_hours: 168, last_run: 1793900000.0, last_count: 3 };
    const calls = agent({ watches: [watch], ...watch });
    const answer = await post(user, "watch", {
      name: "Python Berlin",
      every_hours: "168",
      wish: "Python, gern remote",
      search: "https://data.example/?q=Python&excluded_text=Consulting&page=2",
    });
    expect(answer.notice).toBe("Suchagent „Python Berlin“ sucht ab jetzt wöchentlich und legt neue Stellen hier ab.");
    expect([calls[0]!.method, calls[0]!.url]).toEqual(["POST", `https://agent.example/watches?owner=${user.id}`]);
    // The job database's own params, paging dropped.
    expect(calls[0]!.body).toEqual({
      owner: String(user.id),
      name: "Python Berlin",
      every_hours: 168,
      brief: "Python, gern remote",
      query: "q=Python&excluded_text=Consulting",
    });
    const shown = (await page(user)).watches![0]!;
    expect([shown.everyHours, shown.url, shown.lastRun?.getTime()]).toEqual([
      168,
      "https://data.example/?q=Python",
      1793900000000,
    ]);
    const removed = agent({ deleted: 4 });
    expect((await post(user, "unwatch", { id: "4" })).notice).toBe("Suchagent gelöscht.");
    expect([removed[0]!.method, removed[0]!.url]).toEqual([
      "DELETE",
      `https://agent.example/watches/4?owner=${user.id}`,
    ]);
  });

  it("shows rows for the cards and the edit sheet", async () => {
    const user = await finderUser();
    agent({ watches: [OLD] });
    const shown = (await page(user)).watches![0]!;
    expect([shown.brief, shown.everyHours, shown.since?.toISOString().slice(0, 5)]).toEqual(["Python", 24, "2026-"]);
    expect(shown.filters.map((f) => [f.label, f.value])).toEqual([
      ["Suchtext", "Python"],
      ["Ort", "Berlin"],
    ]);
  });

  it("tells refused filters from an outage", async () => {
    const user = await finderUser();
    const errors = ["", "timed out", "HTTP Error 503: Service Unavailable", "HTTP Error 422: Unprocessable Content"];
    agent({ watches: errors.map((last_error, i) => ({ ...OLD, id: i + 1, last_error })) });
    expect((await page(user)).watches!.map((w) => [w.failed, w.refused])).toEqual([
      [false, false],
      [true, false],
      [true, false],
      [true, true],
    ]);
  });

  it("saves an edit before deleting the old one", async () => {
    const user = await finderUser();
    const fresh = { ...OLD, id: 5, name: "Python remote", every_hours: 168 };
    const calls = agent({ watches: [OLD] }, fresh, { deleted: 4 });
    const answer = await post(user, "editWatch", {
      id: "4",
      name: "Python remote",
      wish: "Python, remote",
      every_hours: "168",
    });
    expect(answer.notice).toBe("Suchagent „Python remote“ gespeichert.");
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST", "DELETE"]);
    expect(calls[1]!.body).toEqual({
      owner: String(user.id),
      name: "Python remote",
      every_hours: 168,
      brief: "Python, remote",
      query: "q=Python&location=Berlin",
    });
    expect(calls[2]!.url).toContain("/watches/4?");
  });

  it("keeps the old one when an edit at the limit is refused", async () => {
    const user = await finderUser();
    const refused = new AgentAnswer(400, '{"detail": "query"}');
    const calls = agent({ watches: [OLD] }, LIMIT, { deleted: 4 }, refused, OLD);
    const answer = await post(user, "editWatch", {
      id: "4",
      name: "Neu",
      wish: "",
      every_hours: "24",
      search: "q=Python&location=Berlin",
    });
    expect(errorsOf(answer)).toEqual({ __all__: ["Der Suchagent hat die Suche nicht angenommen."] });
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST", "DELETE", "POST", "POST"]);
    expect((calls[4]!.body as { name: string }).name).toBe("Python Berlin");
    agent({ watches: [] });
    expect(errorsOf(await post(user, "editWatch", { id: "4" }))).toEqual({
      __all__: ["Diesen Suchagenten gibt es nicht mehr."],
    });
  });

  it("builds a new agent's search from its words", async () => {
    await sharedModel();
    const user = await finderUser();
    const watch = { ...WATCH, name: "Python" };
    fake.answer(aiQuery({ reason: "Python als Suchtext.", q: "Python", location: "Berlin", question: "" }));
    jobdata([]);
    let calls = agent({ watches: [watch], ...watch });
    expect(
      (await post(user, "watch", { name: "Python", wish: "Python in Berlin", hand: { remote_modes: ["hybrid"] } }))
        .notice,
    ).toBe("Suchagent „Python“ sucht ab jetzt täglich und legt neue Stellen hier ab.");
    const query = (calls[0]!.body as { query: string }).query;
    for (const part of ["q=Python", "location=Berlin", "text_scope=title", "remote_modes=hybrid"])
      expect(query).toContain(part);
    expect(await db.select().from(t.suggestions)).toEqual([]); // nothing searched or stored
    await noAi();
    calls = agent({ watches: [watch], ...watch });
    await post(user, "watch", { name: "Python", wish: "Python" });
    expect((calls[0]!.body as { query: string }).query).toContain("q=Python");
  });

  it("explains the agent's limit, its absence and its outage in German", async () => {
    const user = await finderUser();
    agent(LIMIT);
    expect(errorsOf(await post(user, "watch", { search: "q=Python" }))).toEqual({
      __all__: ["Höchstens 5 Suchagenten. Lösch einen, um einen neuen anzulegen."],
    });
    agent(new Error("down"));
    expect((await page(user)).watches).toBeNull();
    expect(errorsOf(await post(user, "watch", { search: "q=Python" }))).toEqual({
      __all__: ["Der Suchagent ist gerade nicht erreichbar. Bitte später erneut versuchen."],
    });
    delete process.env.AGENT_SECRET;
    expect((await page(user)).watches).toBeNull();
    expect(errorsOf(await post(user, "watch", { search: "q=x" }))).toEqual({
      __all__: ["Suchagenten sind hier nicht eingerichtet."],
    });
  });

  it("keeps the sheet's settings and moves them with an edit", async () => {
    const user = await finderUser({ city: "Köln", skills: ["Python", "SQL"] });
    const watch = { ...WATCH, name: "Py" };
    const calls = agent({ watches: [watch], ...watch });
    await post(user, "watch", {
      name: "Py",
      every_hours: "24",
      search: "?q=Python",
      min_fit: "4",
      commute: "60",
      notify: "instant",
    });
    expect((calls[0]!.body as { query: string }).query).toBe("q=Python&location=K%C3%B6ln&radius_km=50");
    const [record] = await db.select().from(t.searchAgents).where(eq(t.searchAgents.watchId, 4));
    expect([record!.minFit, record!.commute, record!.notify]).toEqual([4, "60", "instant"]);
    expect((await page(user)).watches![0]!.notify).toBe("instant");
    // An edit (saved anew at the agent) keeps the settings it doesn't send and moves them to the new id.
    agent({ watches: [watch] }, { ...watch, id: 5 }, { deleted: 4 });
    await post(user, "editWatch", { id: "4", name: "Py 2", notify: "daily" });
    const [moved] = await db.select().from(t.searchAgents).where(eq(t.searchAgents.watchId, 5));
    expect([moved!.id, moved!.minFit, moved!.commute, moved!.notify]).toEqual([record!.id, 4, "60", "daily"]);
  });

  it("carries the hand-set filters into the agent and shows them on its sheet", async () => {
    const user = await finderUser({ city: "Köln" });
    const hand = { remote_modes: ["remote"], offer_types: ["werkstudent"], commute: "45", min_fit: 5 };
    const watch = { ...WATCH, name: "Python" };
    const calls = agent({ watches: [watch], ...watch });
    await post(user, "watch", {
      name: "Python",
      wish: "Python vor Ort",
      search: "https://data.example/?q=Python&location=K%C3%B6ln&radius_km=25&remote_modes=onsite",
      hand,
      min_fit: "5",
      notify: "app",
    });
    const query = (calls[0]!.body as { query: string }).query;
    for (const part of ["q=Python", "remote_modes=remote", "offer_types=werkstudent", "radius_km=35"])
      expect(query).toContain(part);
    const [record] = await db.select().from(t.searchAgents).where(eq(t.searchAgents.watchId, 4));
    expect([record!.hand, record!.commute, record!.minFit]).toEqual([
      { remote_modes: ["remote"], offer_types: ["werkstudent"] },
      "45",
      5,
    ]);
    agent({ watches: [{ ...watch, query }] });
    const row = (await page(user)).watches![0]!;
    expect(row.hand).toEqual({ remote_modes: ["remote"], offer_types: ["werkstudent"], commute: "45" });
    expect(Object.fromEntries(row.filters.map((f) => [f.value, f.hand])).Remote).toBe(true);
  });

  it("counts found, open and kept per agent and moves them with an edit", async () => {
    const user = await finderUser();
    const [record] = await db.insert(t.searchAgents).values({ ownerId: user.id, watchId: 4, found: 2 }).returning();
    await db.insert(t.suggestions).values(
      [1, 2].map((n) => ({
        ownerId: user.id,
        agentId: record!.id,
        jobdataId: hit(n).id as string,
        title: `Job ${n}`,
        url: `https://x.example/${n}`,
      })),
    );
    agent({ watches: [WATCH] });
    let data = await page(user);
    let row = data.watches![0]!;
    expect([row.agent, row.found, row.open, row.kept]).toEqual([record!.id, 2, 2, 0]);
    expect(new Set(data.suggestions.map((s) => s.agent))).toEqual(new Set([record!.id]));
    const [one, two] = data.suggestions.sort((a, b) => a.title.localeCompare(b.title));
    await post(user, "take", { id: String(one!.id) });
    await post(user, "dismiss", { id: String(two!.id) });
    row = (await page(user)).watches![0]!;
    expect([row.found, row.open, row.kept]).toEqual([2, 0, 1]);
    agent({ watches: [WATCH] }, { ...WATCH, id: 5 }, { deleted: 4 });
    await post(user, "editWatch", { id: "4", name: "Neu" });
    agent({ watches: [{ ...WATCH, id: 5 }] });
    data = await page(user);
    row = data.watches![0]!;
    expect([row.id, row.found, row.kept]).toEqual([5, 2, 1]);
  });

  it("pauses one here and resumes it anew", async () => {
    const user = await finderUser();
    await db.insert(t.searchAgents).values({ ownerId: user.id, watchId: 4, found: 3 });
    let calls = agent({ watches: [WATCH] }, { deleted: 4 });
    expect((await post(user, "pauseWatch", { id: "4" })).notice).toBe(
      "Suchagent „Python Berlin“ pausiert. Er sucht erst wieder, wenn du ihn einschaltest.",
    );
    expect(calls.map((c) => c.method)).toEqual(["GET", "DELETE"]);
    agent({ watches: [] });
    let row = (await page(user)).watches![0]!;
    expect([row.id, row.paused, row.name, row.found]).toEqual([null, true, "Python Berlin", 3]);
    expect(row.filters.map((f) => f.value)).toEqual(["Python"]);
    expect(row.since?.toISOString().slice(0, 5)).toBe("2026-");
    const [record] = await db.select().from(t.searchAgents);
    expect(record!.watchId).toBeNull();
    // Edited while paused: only here.
    calls = agent({ watches: [] });
    expect(
      (await post(user, "editWatch", { agent: String(record!.id), name: "Python remote", every_hours: "168" })).notice,
    ).toBe("Suchagent „Python remote“ gespeichert. Er bleibt pausiert.");
    expect(calls).toEqual([]);
    // Resumed: saved anew with the agent, same record and counts.
    const fresh = { ...WATCH, id: 9, name: "Python remote", every_hours: 168 };
    calls = agent(fresh);
    expect((await post(user, "resumeWatch", { agent: String(record!.id) })).notice).toBe(
      "Suchagent „Python remote“ sucht wieder wöchentlich.",
    );
    expect(calls[0]!.body).toMatchObject({ name: "Python remote", every_hours: 168, query: "q=Python" });
    const [after] = await db.select().from(t.searchAgents);
    expect([after!.id, after!.watchId, after!.pausedAt, after!.found]).toEqual([record!.id, 9, null, 3]);
    agent({ watches: [fresh] });
    row = (await page(user)).watches![0]!;
    expect([row.id, row.paused]).toEqual([9, false]);
  });

  it("fails a pause cleanly and counts paused agents toward the limit", async () => {
    const user = await finderUser();
    agent({ watches: [WATCH] }, new Error("down"));
    expect(errorsOf(await post(user, "pauseWatch", { id: "4" }))).toEqual({
      __all__: ["Der Suchagent ist gerade nicht erreichbar. Bitte später erneut versuchen."],
    });
    expect(await db.select().from(t.searchAgents)).toEqual([]); // still running there
    await db
      .insert(t.searchAgents)
      .values([0, 1].map((n) => ({ ownerId: user.id, pausedAt: new Date(), name: `P${n}`, query: "q=x" })));
    const running = [0, 1, 2].map((id) => ({ ...WATCH, id }));
    agent({ watches: running });
    expect(errorsOf(await post(user, "watch", { search: "q=Python" })).__all__![0]).toContain("Höchstens 5");
    const [paused] = await db
      .select()
      .from(t.searchAgents)
      .where(and(eq(t.searchAgents.ownerId, user.id), eq(t.searchAgents.name, "P0")));
    expect((await post(user, "unwatch", { agent: String(paused!.id) })).notice).toBe("Suchagent gelöscht.");
    expect(await db.select().from(t.searchAgents)).toHaveLength(1);
  });
});
