import { eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as schema from "../src/lib/server/db/schema/index.ts";
import {
  checkPassword,
  deleteExpiredSessions,
  endSessions,
  passwordHashOf,
  setPassword,
} from "../src/lib/server/features/accounts/credentials.ts";
import { currentSession, LOGIN_FAILED, safeNext, signIn, signOut } from "../src/lib/server/features/accounts/signin.ts";
import { createUser, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

const ORIGIN = "http://localhost:5173";
const recorded = JSON.parse(readFileSync(new URL("./fixtures/passwords.json", import.meta.url), "utf8")) as {
  hash: { password: string; encoded: string };
};

/** The cookie header a browser would send back after `setCookie`. */
function cookieFrom(headers: Headers): Headers {
  const pairs = headers.getSetCookie().map((cookie) => cookie.split(";")[0]);
  return new Headers({ cookie: pairs.join("; ") });
}

async function login(username: string, password: string, next = "") {
  return signIn(
    db,
    { username, password, next },
    { headers: new Headers({ "user-agent": "Test", "x-forwarded-for": "203.0.113.9" }), origin: ORIGIN },
  );
}

describe("sign-in", () => {
  it("signs in by e-mail (any case) and resolves the session from the cookie", async () => {
    const user = await createUser({ email: "ada@example.com", firstName: "Ada" });
    await setPassword(db, user.id, "Sommer-Regen-42");
    const result = await login(" ADA@example.com ", "Sommer-Regen-42");
    expect(result.target).toBe("/");

    const session = await currentSession(cookieFrom(result.headers));
    expect(session?.user).toEqual({
      id: user.id,
      email: "ada@example.com",
      firstName: "Ada",
      isStaff: false,
    });
    const [row] = await db.select().from(schema.users).where(eq(schema.users.id, user.id));
    expect(row?.lastLogin).toBeInstanceOf(Date);
    const [stored] = await db.select().from(schema.sessions);
    expect(stored).toMatchObject({ userId: user.id, ipAddress: null, userAgent: null });
  });

  it("answers every failure with the same message", async () => {
    const user = await createUser({ email: "b@example.com" });
    await setPassword(db, user.id, "Sommer-Regen-42");
    await expect(login("b@example.com", "falsch")).rejects.toThrow(LOGIN_FAILED);
    await expect(login("nobody@example.com", "Sommer-Regen-42")).rejects.toThrow(LOGIN_FAILED);
    await expect(login("nobody", "x")).rejects.toThrow(LOGIN_FAILED);
    await expect(login("", "")).rejects.toThrow();

    await db.update(schema.users).set({ isActive: false }).where(eq(schema.users.id, user.id));
    await expect(login("b@example.com", "Sommer-Regen-42")).rejects.toThrow(LOGIN_FAILED);
    expect(await db.select().from(schema.sessions)).toHaveLength(0);
  });

  it("drops the session of a deactivated account", async () => {
    const user = await createUser({ email: "c@example.com" });
    await setPassword(db, user.id, "Sommer-Regen-42");
    const cookie = cookieFrom((await login("c@example.com", "Sommer-Regen-42")).headers);
    await db.update(schema.users).set({ isActive: false }).where(eq(schema.users.id, user.id));
    expect(await currentSession(cookie)).toBeNull();
  });

  it("upgrades a PBKDF2 hash on the first sign-in", async () => {
    const user = await createUser({ email: "old@example.com" });
    await db.insert(schema.authAccounts).values({
      userId: user.id,
      accountId: String(user.id),
      providerId: "credential",
      password: recorded.hash.encoded,
    });
    await login("old@example.com", recorded.hash.password);
    expect(await passwordHashOf(db, user.id)).toMatch(/^\$argon2id\$/);
    expect(await checkPassword(db, user.id, recorded.hash.password)).toBe(true);
  });

  it("goes to a safe next, else onboarding while unfinished, else home", async () => {
    const user = await createUser({ email: "d@example.com" });
    await setPassword(db, user.id, "Sommer-Regen-42");
    expect((await login("d@example.com", "Sommer-Regen-42", "/notizen?q=x")).target).toBe("/notizen?q=x");
    expect((await login("d@example.com", "Sommer-Regen-42", "https://evil.example/")).target).toBe("/");
    await db.insert(schema.profiles).values({ userId: user.id, onboardingStep: 2 });
    expect((await login("d@example.com", "Sommer-Regen-42")).target).toBe("/onboarding");
  });

  it("accepts only local next targets", () => {
    expect(safeNext("/a?b=1", ORIGIN)).toBe("/a?b=1");
    expect(safeNext(`${ORIGIN}/x#y`, ORIGIN)).toBe("/x#y");
    expect(safeNext("//evil.example/x", ORIGIN)).toBe("");
    expect(safeNext("/\\evil.example", ORIGIN)).toBe("");
    // A browser drops tabs and line breaks, which would turn these into `//evil.example`.
    expect(safeNext("/\t/evil.example", ORIGIN)).toBe("");
    expect(safeNext("/\t\\evil.example", ORIGIN)).toBe("");
    expect(safeNext("/\n/evil.example", ORIGIN)).toBe("");
    expect(safeNext("javascript:alert(1)", ORIGIN)).toBe("");
  });
});

describe("sessions", () => {
  it("signs out, ends other sessions and cleans up expired ones", async () => {
    const user = await createUser({ email: "e@example.com" });
    await setPassword(db, user.id, "Sommer-Regen-42");
    const first = cookieFrom((await login("e@example.com", "Sommer-Regen-42")).headers);
    const second = cookieFrom((await login("e@example.com", "Sommer-Regen-42")).headers);
    const keep = (await currentSession(second))!.token;

    await endSessions(db, user.id, { except: keep });
    expect(await currentSession(first)).toBeNull();
    expect(await currentSession(second)).not.toBeNull();

    await signOut(second);
    expect(await currentSession(second)).toBeNull();
    await expect(signOut(new Headers())).resolves.toBeDefined();

    await db.insert(schema.sessions).values({ userId: user.id, token: "old", expiresAt: new Date(Date.now() - 1000) });
    expect(await deleteExpiredSessions(db)).toBe(1);
  });
});
