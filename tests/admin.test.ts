// The staff area (/admin).
import type { Cookies } from "@sveltejs/kit";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { NOTHING_SELECTED } from "../src/lib/schemas/admin.ts";
import * as schema from "../src/lib/server/db/schema/index.ts";
import { NotFoundError } from "../src/lib/server/errors.ts";
import { changeAiAllowance, setUsersActive, weekStart } from "../src/lib/server/features/admin/commands.ts";
import { listFeedback, listUsers } from "../src/lib/server/features/admin/queries.ts";
import { isSuperuser } from "../src/lib/server/features/admin/staff.ts";
import { takeFlash } from "../src/lib/server/http/flash.ts";
import { load as layoutLoad } from "../src/routes/(app)/admin/+layout.server.ts";
import { load as indexLoad } from "../src/routes/(app)/admin/+page.server.ts";
import { load as feedbackLoad } from "../src/routes/(app)/admin/feedback/+page.server.ts";
import { actions as userActions, load as usersLoad } from "../src/routes/(app)/admin/users/+page.server.ts";
import { createJob, createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

type User = typeof schema.users.$inferSelect;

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

function post(path: string, fields: Record<string, string | string[]>): Request {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields))
    for (const item of Array.isArray(value) ? value : [value]) body.append(name, item);
  return new Request(`http://app.test${path}`, { method: "POST", body });
}

/** Runs a page action as SvelteKit would: the posted form, the signed-in user, cookies and the action URL. */
async function run(
  action: (event: never) => unknown,
  user: User | null,
  path: string,
  fields: Record<string, string | string[]>,
  cookies = fakeCookies(),
) {
  const event = {
    request: post(path, fields),
    locals: { user: user && ctxFor(user).user },
    cookies,
    url: new URL(`http://app.test${path}`),
  };
  try {
    return { result: await action(event as never), cookies };
  } catch (thrown) {
    return { thrown, cookies };
  }
}

function pageEvent(user: User | null, path: string, cookies = fakeCookies()) {
  const headers: Record<string, string> = {};
  return {
    event: {
      locals: { user: user && ctxFor(user).user },
      url: new URL(`http://app.test${path}`),
      cookies,
      setHeaders: (values: Record<string, string>) => Object.assign(headers, values),
    } as never,
    headers,
    cookies,
  };
}

describe("staff gate", () => {
  it("answers 404, not 403, to signed-in users without staff rights on every page", async () => {
    const user = await createUser();
    const loads: ((event: never) => unknown)[] = [layoutLoad, indexLoad, usersLoad, feedbackLoad];
    for (const load of loads) {
      const { event } = pageEvent(user, "/admin/users");
      await expect(Promise.resolve().then(() => load(event))).rejects.toMatchObject({ status: 404 });
    }
    const { event } = pageEvent(null, "/admin/users");
    await expect(Promise.resolve().then(() => usersLoad(event))).rejects.toMatchObject({ status: 404 });
  });

  it("opens the area to staff; /admin leads to the user list", async () => {
    const staff = await createUser({ isStaff: true });
    expect(await layoutLoad(pageEvent(staff, "/admin").event)).toEqual({ canManageAi: false });
    await expect(Promise.resolve().then(() => indexLoad(pageEvent(staff, "/admin").event))).rejects.toMatchObject({
      status: 307,
      location: "/admin/users",
    });
  });

  it("refuses every action to non-staff with 404 and changes nothing", async () => {
    const user = await createUser();
    const target = await createUser();
    const attempts = [
      run(userActions.active, user, "/admin/users?/active", { id: String(target.id), active: "false" }),
      run(userActions.ai, user, "/admin/users?/ai", { id: String(target.id), change: "unlimited" }),
      run(userActions.active, null, "/admin/users?/active", { id: String(target.id), active: "false" }),
    ];
    for (const attempt of await Promise.all(attempts)) expect(attempt.thrown).toMatchObject({ status: 404 });
    expect((await db.select().from(schema.users).where(eq(schema.users.id, target.id)))[0]?.isActive).toBe(true);
    expect(await db.select().from(schema.aiAllowances)).toEqual([]);
  });

  it("checks staff inside every query and command too", async () => {
    const ctx = ctxFor(await createUser());
    const calls: (() => Promise<unknown>)[] = [
      () => listUsers(ctx, {}),
      () => listFeedback(ctx, {}),
      () => isSuperuser(ctx),
      () => setUsersActive(ctx, { id: "1", active: "false" }),
      () => changeAiAllowance(ctx, { id: "1", change: "reset" }),
    ];
    for (const call of calls) await expect(Promise.resolve().then(call)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("users", () => {
  it("lists users by e-mail with jobs, AI consumption, allowance and inviter", async () => {
    const now = new Date("2026-12-10T12:00:00Z");
    const staff = await createUser({ email: "admin@example.com", isStaff: true });
    const ada = await createUser({
      email: "ada@example.com",
      firstName: "Ada",
      lastName: "Lovelace",
      invitedById: staff.id,
    });
    await createJob(ada);
    await createJob(ada);
    const usage = { userId: ada.id, promptTokens: 1000, completionTokens: 234 };
    await db.insert(schema.aiUsage).values([
      { ...usage, sharedKey: true, createdAt: new Date("2026-12-01T00:00:00Z") },
      { ...usage, sharedKey: false, createdAt: new Date("2026-10-01T00:00:00Z") },
    ]);
    await db
      .insert(schema.aiAllowances)
      .values({ userId: ada.id, sharedTokens: 1500, sharedTokensPeriod: "2026-12-07" });

    const list = await listUsers(ctxFor(staff), {}, now);
    expect(list.total).toBe(2);
    expect(list.rows.map((row) => row.email)).toEqual(["ada@example.com", "admin@example.com"]);
    expect(list.rows[0]).toMatchObject({
      firstName: "Ada",
      lastName: "Lovelace",
      isActive: true,
      isStaff: false,
      jobs: 2,
      tokensMonth: 1234,
      tokensTotal: 2468,
      sharedRequests: 1,
      allowanceUsed: 1500,
      unlimitedAi: false,
      invitedBy: "admin@example.com",
    });
    expect(list.rows[0]?.createdAt).toBeInstanceOf(Date);
    expect(list.rows[1]).toMatchObject({
      jobs: 0,
      tokensTotal: 0,
      allowanceUsed: 0,
      unlimitedAi: true,
      invitedBy: null,
    });
  });

  it("searches: every word in e-mail or name", async () => {
    const staff = await createUser({ email: "admin@example.com", isStaff: true });
    await createUser({ email: "ada@example.com", firstName: "Ada", lastName: "Lovelace" });
    await createUser({ email: "grace@example.com", firstName: "Grace", lastName: "Hopper" });
    const names = async (q: string) => (await listUsers(ctxFor(staff), { q })).rows.map((row) => row.firstName);
    expect(await names("lovelace")).toEqual(["Ada"]);
    expect(await names("GRACE@")).toEqual(["Grace"]);
    expect(await names("ada hopper")).toEqual([]);
    expect(await names("100%")).toEqual([]);
  });

  it("pages by 100", async () => {
    const staff = await createUser({ isStaff: true });
    await db
      .insert(schema.users)
      .values(Array.from({ length: 120 }, (_, index) => ({ email: `u${String(index).padStart(3, "0")}@example.com` })));
    const second = await listUsers(ctxFor(staff), { page: "2" });
    expect([second.page, second.pages, second.total, second.rows.length]).toEqual([2, 2, 121, 21]);
    expect((await listUsers(ctxFor(staff), { page: "99" })).page).toBe(2);
  });

  it("leaves staff and superuser accounts to superusers", async () => {
    const staff = await createUser({ isStaff: true });
    const colleague = await createUser({ isStaff: true });
    const boss = await createUser({ isStaff: true, isSuperuser: true });
    const plain = await createUser();
    const active = async (user: User) =>
      (await db.select().from(schema.users).where(eq(schema.users.id, user.id)))[0]?.isActive;
    const ids = [colleague, boss, plain].map((user) => String(user.id));
    expect((await setUsersActive(ctxFor(staff), { id: ids, active: "false" })).notices[0]?.text).toBe(
      "1 Konto deaktiviert.",
    );
    expect([await active(colleague), await active(boss), await active(plain)]).toEqual([true, true, false]);
    await setUsersActive(ctxFor(boss), { id: [String(colleague.id)], active: "false" });
    expect(await active(colleague)).toBe(false);
  });

  it("deactivates and activates the ticked accounts; deactivating signs them out", async () => {
    const staff = await createUser({ isStaff: true });
    const a = await createUser();
    const b = await createUser();
    const other = await createUser();
    const expiresAt = new Date(Date.now() + 86_400_000);
    await db.insert(schema.sessions).values([
      { token: "a", userId: a.id, expiresAt },
      { token: "other", userId: other.id, expiresAt },
    ]);

    const { thrown, cookies } = await run(userActions.active, staff, "/admin/users?/active&q=example&page=1", {
      id: [String(a.id), String(b.id)],
      active: "false",
    });
    expect(thrown).toMatchObject({ status: 303, location: "/admin/users?q=example&page=1" });
    expect(takeFlash(cookies)).toEqual([{ text: "2 Konten deaktiviert.", kind: "success" }]);
    const active = async (user: User) =>
      (await db.select().from(schema.users).where(eq(schema.users.id, user.id)))[0]?.isActive;
    expect([await active(a), await active(b), await active(other)]).toEqual([false, false, true]);
    expect((await db.select().from(schema.sessions)).map((row) => row.token)).toEqual(["other"]);

    const again = await run(userActions.active, staff, "/admin/users?/active", { id: String(a.id), active: "true" });
    expect(again.thrown).toMatchObject({ status: 303, location: "/admin/users" });
    expect(takeFlash(again.cookies)).toEqual([{ text: "1 Konto aktiviert.", kind: "success" }]);
    expect(await active(a)).toBe(true);
  });

  it("asks for ticked rows with a message", async () => {
    const staff = await createUser({ isStaff: true });
    const { result } = await run(userActions.active, staff, "/admin/users?/active", { active: "false" });
    expect(result).toMatchObject({ status: 400, data: { errors: { id: [NOTHING_SELECTED] } } });
  });
});

describe("AI allowance actions", () => {
  async function allowance(user: User) {
    return (await db.select().from(schema.aiAllowances).where(eq(schema.aiAllowances.userId, user.id)))[0];
  }

  it("resets tokens and calls to this week and keeps the usage history", async () => {
    const admin = await createUser({ isStaff: true, isSuperuser: true });
    const member = await createUser();
    await db
      .insert(schema.aiAllowances)
      .values({ userId: member.id, sharedTokens: 100, sharedCalls: 4, sharedTokensPeriod: "2026-10-12" });
    await db.insert(schema.aiUsage).values({ userId: member.id, sharedKey: true, promptTokens: 100 });
    const wednesday = new Date("2026-10-21T10:00:00Z");

    const { notices } = await changeAiAllowance(ctxFor(admin), { id: String(member.id), change: "reset" }, wednesday);
    expect(notices).toEqual([
      { text: "KI-Tokenkontingent zurückgesetzt: 1 Benutzer. Nutzungsverlauf bleibt erhalten.", kind: "success" },
    ]);
    expect(await allowance(member)).toMatchObject({
      sharedTokens: 0,
      sharedCalls: 0,
      sharedTokensPeriod: "2026-10-19",
    });
    expect(await db.select().from(schema.aiUsage)).toHaveLength(1);
  });

  it("grants unlimited access, creating a missing allowance, only for the ticked user", async () => {
    const admin = await createUser({ isStaff: true, isSuperuser: true });
    const member = await createUser();
    const other = await createUser();
    await db.insert(schema.aiAllowances).values({ userId: other.id, sharedTokensPeriod: "2026-12-07" });

    const { thrown, cookies } = await run(userActions.ai, admin, "/admin/users?/ai", {
      id: String(member.id),
      change: "unlimited",
    });
    expect(thrown).toMatchObject({ status: 303, location: "/admin/users" });
    expect(takeFlash(cookies)).toEqual([
      { text: "Unbegrenzten KI-Zugang erlaubt: 1 Benutzer. Nutzungsverlauf bleibt erhalten.", kind: "success" },
    ]);
    expect(await allowance(member)).toMatchObject({ unlimited: true, sharedTokensPeriod: weekStart() });
    expect((await allowance(other))?.unlimited).toBe(false);
    expect((await listUsers(ctxFor(admin), { q: member.email })).rows[0]?.unlimitedAi).toBe(true);
  });

  it("restores the normal allowance and warns that staff stay unlimited", async () => {
    const admin = await createUser({ isStaff: true, isSuperuser: true });
    const member = await createUser();
    await db
      .insert(schema.aiAllowances)
      .values({ userId: member.id, unlimited: true, sharedTokensPeriod: "2026-12-07" });

    const plain = await changeAiAllowance(ctxFor(admin), { id: String(member.id), change: "limited" });
    expect(plain.notices).toEqual([
      { text: "Normales KI-Freikontingent aktiviert: 1 Benutzer. Nutzungsverlauf bleibt erhalten.", kind: "success" },
    ]);
    expect((await allowance(member))?.unlimited).toBe(false);

    const withStaff = await changeAiAllowance(ctxFor(admin), {
      id: [String(member.id), String(admin.id)],
      change: "limited",
    });
    expect(withStaff.notices).toEqual([
      { text: "Normales KI-Freikontingent aktiviert: 2 Benutzer. Nutzungsverlauf bleibt erhalten.", kind: "success" },
      { text: "Administratoren haben weiterhin unbegrenzten gemeinsamen KI-Zugang.", kind: "warning" },
    ]);
  });

  it("is for superusers only: staff without it get 404 and don't see the actions", async () => {
    const staff = await createUser({ isStaff: true });
    const member = await createUser();
    const { thrown } = await run(userActions.ai, staff, "/admin/users?/ai", {
      id: String(member.id),
      change: "unlimited",
    });
    expect(thrown).toMatchObject({ status: 404 });
    expect(await allowance(member)).toBeUndefined();
    expect((await usersLoad(pageEvent(staff, "/admin/users").event)).canManageAi).toBe(false);
    const admin = await createUser({ isStaff: true, isSuperuser: true });
    expect((await usersLoad(pageEvent(admin, "/admin/users").event)).canManageAi).toBe(true);
  });

  it("counts the week from Monday in Berlin time", () => {
    expect(weekStart(new Date("2026-10-25T21:00:00Z"))).toBe("2026-10-19"); // Sunday 23:00 in Berlin
    expect(weekStart(new Date("2026-10-25T23:30:00Z"))).toBe("2026-10-26"); // Monday 00:30 in Berlin
    expect(weekStart(new Date("2026-10-26T00:00:00Z"))).toBe("2026-10-26");
  });
});

describe("feedback", () => {
  it("lists feedback newest first and searches text, author and page", async () => {
    const staff = await createUser({ isStaff: true });
    const ada = await createUser({ email: "ada@example.com" });
    await db.insert(schema.feedback).values([
      { userId: ada.id, page: "/jobs/1", text: "Älter", createdAt: new Date("2026-01-01T00:00:00Z") },
      { userId: staff.id, page: "", text: "Neuer Text", createdAt: new Date("2026-02-01T00:00:00Z") },
    ]);
    const data = await feedbackLoad(pageEvent(staff, "/admin/feedback").event);
    expect(data.feedback.rows.map((row) => row.text)).toEqual(["Neuer Text", "Älter"]);
    expect(data.feedback.rows[1]).toMatchObject({ user: "ada@example.com", page: "/jobs/1" });
    const search = async (q: string) => (await listFeedback(ctxFor(staff), { q })).rows.map((row) => row.text);
    expect(await search("ada@")).toEqual(["Älter"]);
    expect(await search("/jobs")).toEqual(["Älter"]);
    expect(await search("neuer")).toEqual(["Neuer Text"]);
  });
});
