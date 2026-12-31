import type { Cookies } from "@sveltejs/kit";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as schema from "../src/lib/server/db/schema/index.ts";
import { ensureInviteKey, shellData } from "../src/lib/server/features/accounts/shell.ts";
import { addFlash, takeFlash } from "../src/lib/server/http/flash.ts";
import { load as appLayoutLoad } from "../src/routes/(app)/+layout.server.ts";
import { createJob, createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

function fakeCookies(): Cookies {
  const jar = new Map<string, string>();
  return {
    get: (name: string) => jar.get(name),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
    serialize: () => "",
  } as unknown as Cookies;
}

describe("shell", () => {
  it("counts only the user's undismissed suggestions", async () => {
    const user = await createUser();
    const other = await createUser();
    const hit = (ownerId: number, dismissedAt: Date | null = null) => ({
      ownerId,
      jobdataId: crypto.randomUUID(),
      dismissedAt,
    });
    await db.insert(schema.suggestions).values([hit(user.id), hit(user.id), hit(user.id, new Date()), hit(other.id)]);
    expect((await shellData(ctxFor(user))).openSuggestions).toBe(2);
  });

  it("creates the invite key once and keeps it", async () => {
    const user = await createUser();
    const first = await ensureInviteKey(ctxFor(user));
    expect(first).toMatch(/^[\w-]{16}$/);
    expect(await ensureInviteKey(ctxFor(user))).toBe(first);
  });

  it("sends signed-out visitors to the login with the page to return to", async () => {
    const event = {
      locals: { user: null },
      url: new URL("http://app.test/notizen?q=x"),
      cookies: fakeCookies(),
      depends: () => {},
    };
    await expect(appLayoutLoad(event as never)).rejects.toMatchObject({
      status: 303,
      location: "/login?next=%2Fnotizen%3Fq%3Dx",
    });
  });

  it("loads the shell signed in and hands out flash notices once", async () => {
    const user = await createUser({ firstName: "Ada", isStaff: true });
    const cookies = fakeCookies();
    addFlash(cookies, "Bewerbung angelegt");
    const event = { locals: { user: ctxFor(user).user }, url: new URL("http://app.test/"), cookies, depends: () => {} };
    const data = await appLayoutLoad(event as never);
    expect(data.shell).toMatchObject({
      firstName: "Ada",
      isStaff: true,
      openSuggestions: 0,
      flash: [{ text: "Bewerbung angelegt", kind: "success" }],
    });
    expect(data.shell.inviteUrl).toMatch(/^http:\/\/app\.test\/invite\/[\w-]{16}$/);
    expect(takeFlash(cookies)).toEqual([]);
  });
});

describe("account deletion", () => {
  it("removes every row the user owns through the foreign keys", async () => {
    const user = await createUser();
    const other = await createUser();
    await createJob(other);
    const job = await createJob(user);
    const [profile] = await db.insert(schema.profiles).values({ userId: user.id }).returning();
    await db
      .insert(schema.experiences)
      .values({ profileId: profile!.id, title: "t", company: "c", start: "2024-01-01" });
    await db.insert(schema.notes).values({ ownerId: user.id, jobId: job.id, text: "n" });
    await db.insert(schema.jobActions).values({ ownerId: user.id, jobId: job.id, title: "a" });
    await db.insert(schema.coverLetters).values({ jobId: job.id });
    await db.insert(schema.analysisResults).values({ jobId: job.id, kind: "digest" });
    await db.insert(schema.sessions).values({ userId: user.id, token: "t", expiresAt: new Date(Date.now() + 60_000) });

    await db.delete(schema.users).where(eq(schema.users.id, user.id));

    const { rows } = await db.execute<{ table: string; n: number }>(sql`
      select 'jobs' as table, count(*)::int as n from jobs where owner_id = ${user.id}
      union all select 'profiles', count(*)::int from profiles where user_id = ${user.id}
      union all select 'experiences', count(*)::int from experiences
      union all select 'notes', count(*)::int from notes
      union all select 'job_actions', count(*)::int from job_actions
      union all select 'cover_letters', count(*)::int from cover_letters
      union all select 'analysis_results', count(*)::int from analysis_results
      union all select 'sessions', count(*)::int from sessions`);
    expect(rows.filter((row) => row.n > 0)).toEqual([]);
    expect(await db.select().from(schema.jobs)).toHaveLength(1);
  });
});
