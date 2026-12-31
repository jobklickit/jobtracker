// Brief §13: at most 10 database queries a page load, none inside loops. Each page's budget is what it needs today;
// a change that adds a query to a page fails here and has to raise the budget on purpose (never above 10).
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { cachedDb } from "../src/lib/server/db/read-cache.ts";
import { users } from "../src/lib/server/db/schema/index.ts";
import { seedDemo } from "../src/lib/server/features/accounts/demo.ts";
import { currentSession } from "../src/lib/server/features/accounts/signin.ts";
import { passung } from "../src/lib/server/features/analysis/passung.ts";
import { jobDocuments } from "../src/lib/server/features/documents/queries.ts";
import { jobInterview } from "../src/lib/server/features/interview/queries.ts";
import { jobPage } from "../src/lib/server/features/jobs/page.ts";
import { jobNotes } from "../src/lib/server/features/notes/queries.ts";
import { jobPlanner } from "../src/lib/server/features/planner/queries.ts";
import { ctxFor, db, useCleanDatabase } from "./db.ts";
import { loadPage, pages, seedSpeedData, signInCookie } from "./page-loads.ts";
import { recordQueries } from "./queries.ts";

useCleanDatabase();

const BUDGET: Record<string, number> = {
  Start: 10,
  Stelle: 6,
  Entdecken: 7,
  Notizen: 4,
  Profil: 9,
  "Profil (Suche)": 9,
  Einstellungen: 10,
  "Onboarding Fragen": 7,
  "Onboarding Lebenslauf": 7,
  "Onboarding Prüfen": 7,
  "Onboarding Fertig": 7,
};

/** The statements of one load of every page; the first load of each runs before (it may create rows once). */
async function countAll(cookie: Headers, jobId: number): Promise<Record<string, string[]>> {
  const counts: Record<string, string[]> = {};
  for (const [name, page] of Object.entries(pages(jobId))) {
    await loadPage(cookie, page.path, page.loads, page.params);
    counts[name] = (await recordQueries(() => loadPage(cookie, page.path, page.loads, page.params))).queries;
  }
  return counts;
}

describe("query budget per page load (brief §13)", () => {
  it("keeps every page within its budget on 300 jobs, and the count does not grow with the jobs", async () => {
    const small = await seedDemo(db, { email: "klein@example.com", password: "demo" });
    const [smallJob] = await db
      .execute<{ id: number }>(
        sql`select id from jobs where owner_id = ${small.user.id} and status = 'INTERVIEW' limit 1`,
      )
      .then((result) => result.rows);
    const few = await countAll(await signInCookie("klein@example.com"), Number(smallJob!.id));

    const { user, jobId, jobs } = await seedSpeedData(300);
    expect(jobs).toBe(300);
    const many = await countAll(await signInCookie(user.email), jobId);

    expect(Object.keys(many)).toEqual(Object.keys(BUDGET));
    for (const [name, queries] of Object.entries(many)) {
      expect(BUDGET[name], name).toBeLessThanOrEqual(10);
      expect(queries.length, `${name}:\n${queries.join("\n")}`).toBeLessThanOrEqual(BUDGET[name]!);
      // No query per job, note, task or suggestion: 8 jobs and 300 jobs cost the same.
      expect(queries.length, name).toBe(few[name]!.length);
    }
  });

  it("looks up the session with its user in one query", async () => {
    const { user } = await seedDemo(db, { password: "demo" });
    const cookie = await signInCookie(user.email);
    const { result, queries } = await recordQueries(() => currentSession(cookie));
    expect(result?.user.id).toBe(user.id);
    expect(queries).toHaveLength(1);
  });

  it("the job page's sections read the same with and without the load's read cache", async () => {
    const { user, jobId } = await seedSpeedData(16);
    const cookie = await signInCookie(user.email);
    const page = pages(jobId).Stelle!;
    // Twice: the first visit clears the unread marker, the second shows what every later one shows.
    await loadPage(cookie, page.path, page.loads, page.params);
    const [, loaded] = (await loadPage(cookie, page.path, page.loads, page.params)) as [unknown, object];
    const ctx = ctxFor(user);
    const [job, notes, planner, fit, documents, interview] = await Promise.all([
      jobPage(ctx, jobId),
      jobNotes(ctx, jobId),
      jobPlanner(ctx, jobId),
      passung(ctx, jobId),
      jobDocuments(ctx, jobId),
      jobInterview(ctx, jobId),
    ]);
    // The clock's fields (Berlin's day and time) are left out: the two reads may fall into different minutes.
    const sections = (data: object) =>
      JSON.parse(JSON.stringify(data, (key, value) => (key === "now" || key === "today" ? undefined : value)));
    expect(sections(loaded)).toEqual(sections({ job, notes, planner, passung: fit, documents, interview }));
  });
});

describe("a load's read cache (db/read-cache.ts)", () => {
  let id: number;
  beforeEach(async () => {
    const [user] = await db.insert(users).values({ email: "cache@example.com", firstName: "Eva" }).returning();
    id = user!.id;
  });
  const name = (handle: typeof db) =>
    handle
      .select({ firstName: users.firstName })
      .from(users)
      .where(eq(users.id, id))
      .then(([row]) => row!.firstName);

  it("sends an identical read once, also when asked at the same time", async () => {
    const cached = cachedDb();
    const { result, queries } = await recordQueries(() => Promise.all([name(cached), name(cached), name(cached)]));
    expect(result).toEqual(["Eva", "Eva", "Eva"]);
    expect(queries).toHaveLength(1);
  });

  it("reads again after a write, also after one in a transaction", async () => {
    const cached = cachedDb();
    expect(await name(cached)).toBe("Eva");
    await cached.update(users).set({ firstName: "Ida" }).where(eq(users.id, id));
    expect(await name(cached)).toBe("Ida");
    await cached.transaction(async (tx) => {
      await tx.update(users).set({ firstName: "Una" }).where(eq(users.id, id));
    });
    expect(await name(cached)).toBe("Una");
    // A write by someone else is not seen within the request, as if it happened after it.
    await db.update(users).set({ firstName: "Zoe" }).where(eq(users.id, id));
    expect(await name(cached)).toBe("Una");
  });

  it("hands out copies: changing one answer does not change the next", async () => {
    const cached = cachedDb();
    const read = () => cached.execute<{ tags: string[] }>(sql`select '["a"]'::jsonb as tags`);
    const first = await read();
    first.rows[0]!.tags.push("b");
    expect((await read()).rows[0]!.tags).toEqual(["a"]);
  });
});
