// Password reset and e-mail verification. The commands, the worker's
// tasks with their mails, better-auth checking and spending the tokens, the pages' actions and loads.
import type { Cookies } from "@sveltejs/kit";
import { createEmailVerificationToken } from "better-auth/api";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as t from "../src/lib/server/db/schema/index.ts";
import { env } from "../src/lib/server/env.ts";
import { checkPassword, setPassword } from "../src/lib/server/features/accounts/credentials.ts";
import { register } from "../src/lib/server/features/accounts/registration.ts";
import {
  RESET_DONE,
  RESET_LINK_INVALID,
  RESET_SENT,
  requestPasswordReset,
  resetPassword,
  resetTarget,
  verifyEmail,
} from "../src/lib/server/features/accounts/recovery.ts";
import {
  hashResetIdentifier,
  issueResetToken,
  RESET_PREFIX,
  RESET_TOKEN_SECONDS,
  sendPasswordReset,
} from "../src/lib/server/features/accounts/reset-tokens.ts";
import { changeEmail } from "../src/lib/server/features/accounts/settings.ts";
import { shellData } from "../src/lib/server/features/accounts/shell.ts";
import { currentSession, LOGIN_FAILED, signIn } from "../src/lib/server/features/accounts/signin.ts";
import { createToken, userForToken } from "../src/lib/server/features/accounts/tokens.ts";
import {
  ALREADY_VERIFIED,
  resendVerification,
  sendVerification,
  VERIFICATION_QUEUED,
  VERIFICATION_UNAVAILABLE,
  verificationToken,
  VERIFY_TOKEN_SECONDS,
} from "../src/lib/server/features/accounts/verification.ts";
import { outbox } from "../src/lib/server/features/notifications/mail.ts";
import { ValidationError } from "../src/lib/server/errors.ts";
import { drain, stopBoss } from "../src/lib/server/queue/boss.ts";
import { load as appLayoutLoad } from "../src/routes/(app)/+layout.server.ts";
import { actions as forgotActions } from "../src/routes/(public)/forgot-password/+page.server.ts";
import {
  actions as resetActions,
  load as resetLoad,
} from "../src/routes/(public)/reset-password/[token]/+page.server.ts";
import { load as verifyLoad } from "../src/routes/(public)/verify-email/[token]/+page.server.ts";
import { POST as resendPost } from "../src/routes/verify-email/+server.ts";
import { createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();
afterAll(() => stopBoss({ graceful: false }));

const PASSWORD = "Sommer-Regen-42";
const NEW_PASSWORD = "Herbst-Nebel-17";
const ORIGIN = "http://localhost:5173";

beforeEach(async () => {
  // Jobs left from an earlier test (their users are gone) run now, so each test sees only its own mails.
  await drain(sendPasswordReset, sendVerification);
  outbox.length = 0;
});
afterEach(() => vi.useRealTimers());

async function userWithPassword(overrides: Parameters<typeof createUser>[0] = {}) {
  const user = await createUser(overrides);
  await setPassword(db, user.id, PASSWORD);
  return user;
}

/** The last path segment of the link in a mail's text (the token), checking the link's address. */
function linkToken(text: string, page: string): string {
  const match = new RegExp(`${env.appSiteUrl}/${page}/(\\S+)`).exec(text);
  if (!match?.[1]) throw new Error(`no ${page} link in: ${text}`);
  return match[1];
}

async function errorsOf(fn: () => Promise<unknown>): Promise<Record<string, string[]>> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof ValidationError) return error.fields;
    throw error;
  }
  throw new Error("no ValidationError");
}

function fakeCookies() {
  const jar = new Map<string, string>();
  const deleted: string[] = [];
  const cookies = {
    get: (name: string) => jar.get(name),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => {
      deleted.push(name);
      jar.delete(name);
    },
    serialize: () => "",
  } as unknown as Cookies;
  return { cookies, jar, deleted };
}

async function login(email: string, password: string) {
  return signIn(db, { username: email, password }, { headers: new Headers(), origin: ORIGIN });
}

/** The cookie header a browser would send back after a sign-in. */
function cookieFrom(headers: Headers): Headers {
  return new Headers({
    cookie: headers
      .getSetCookie()
      .map((cookie) => cookie.split(";")[0])
      .join("; "),
  });
}

/** Asks for a reset of `email` and runs the worker's task; returns the token of the mail sent, if any. */
async function requestToken(email: string): Promise<string | null> {
  expect(await requestPasswordReset({ email })).toBe(RESET_SENT);
  await drain(sendPasswordReset);
  const mail = outbox.find((sent) => sent.to === email);
  return mail ? linkToken(mail.text, "reset-password") : null;
}

describe("asking for a reset link", () => {
  it("mails a link on the configured app address; the table only holds the token's hash", async () => {
    const user = await userWithPassword({ email: "ada@example.com" });
    expect(await requestPasswordReset({ email: " ADA@example.com " })).toBe(RESET_SENT);
    expect(await drain(sendPasswordReset)).toBe(1);
    expect(outbox).toHaveLength(1);
    const [mail] = outbox;
    expect(mail?.to).toBe("ada@example.com");
    expect(mail?.subject).toBe("Neues Passwort für jobklick.it");
    expect(mail?.text).toContain("Der Link gilt eine Stunde und funktioniert nur einmal.");
    const token = linkToken(mail!.text, "reset-password");
    expect(mail?.html).toContain(`href="${env.appSiteUrl}/reset-password/${token}"`);

    const [row] = await db.select().from(t.verifications);
    expect(row?.value).toBe(String(user.id));
    expect(row?.identifier).toBe(await hashResetIdentifier(RESET_PREFIX + token));
    expect(row?.identifier).not.toContain(token);
    const lifetime = row!.expiresAt.getTime() - Date.now();
    expect(lifetime).toBeGreaterThan((RESET_TOKEN_SECONDS - 60) * 1000);
    expect(lifetime).toBeLessThanOrEqual(RESET_TOKEN_SECONDS * 1000);
    expect(await resetTarget(db, token)).toMatchObject({ id: user.id, email: "ada@example.com" });
  });

  it("answers an unknown or deactivated address the same, with the same work in the request, and mails nothing", async () => {
    await userWithPassword({ email: "off@example.com", isActive: false });
    for (const email of ["nobody@example.com", "off@example.com"]) {
      expect(await requestPasswordReset({ email })).toBe(RESET_SENT);
      // The request queued a job like for any account; only the worker tells them apart.
      expect(await drain(sendPasswordReset)).toBe(1);
    }
    expect(outbox).toEqual([]);
    expect(await db.select().from(t.verifications)).toEqual([]);
  });

  it("refuses what is not an e-mail address (the same for every address)", async () => {
    expect(await errorsOf(() => requestPasswordReset({ email: "kaputt" }))).toEqual({
      email: ["Bitte gültige E-Mail-Adresse eingeben."],
    });
    expect(await errorsOf(() => requestPasswordReset({}))).toHaveProperty("email");
  });

  it("the page's action answers with the one notice", async () => {
    await userWithPassword({ email: "page@example.com" });
    for (const email of ["page@example.com", "unknown@example.com"]) {
      const request = new Request("http://app.test/forgot-password", {
        method: "POST",
        body: new URLSearchParams({ email }),
      });
      expect(await forgotActions.default({ request } as never)).toEqual({ notice: RESET_SENT });
    }
  });
});

describe("setting a new password from the link", () => {
  it("checks the rules of registration and settings first, then sets it", async () => {
    const user = await userWithPassword({ email: "grace.hopper@example.com", firstName: "Grace" });
    const token = (await requestToken("grace.hopper@example.com"))!;
    expect(await errorsOf(() => resetPassword(db, token, { new_password1: "a", new_password2: "b" }))).toEqual({
      new_password2: ["Die beiden Passwörter sind nicht identisch."],
    });
    expect(
      await errorsOf(() => resetPassword(db, token, { new_password1: "12345678", new_password2: "12345678" })),
    ).toEqual({
      new_password2: [
        "Dieses Passwort ist zu kurz. Es muss mindestens 10 Zeichen enthalten.",
        "Dieses Passwort ist zu üblich.",
        "Dieses Passwort ist komplett numerisch.",
      ],
    });
    expect(
      (await errorsOf(() => resetPassword(db, token, { new_password1: "gracehopper", new_password2: "gracehopper" })))
        .new_password2,
    ).toContain("Das Passwort ist zu ähnlich zu E-Mail-Adresse.");
    // Refused tries leave the link usable.
    expect(await resetTarget(db, token)).not.toBeNull();

    expect(await resetPassword(db, token, { new_password1: NEW_PASSWORD, new_password2: NEW_PASSWORD })).toBe(user.id);
    expect(await checkPassword(db, user.id, NEW_PASSWORD)).toBe(true);
    expect(await checkPassword(db, user.id, PASSWORD)).toBe(false);
    await expect(login("grace.hopper@example.com", PASSWORD)).rejects.toThrow(LOGIN_FAILED);
    expect((await login("grace.hopper@example.com", NEW_PASSWORD)).userId).toBe(user.id);
  });

  it("signs the user out everywhere but keeps API and MCP tokens", async () => {
    const user = await userWithPassword({ email: "sessions@example.com" });
    const browsers = [await login("sessions@example.com", PASSWORD), await login("sessions@example.com", PASSWORD)];
    const other = await userWithPassword({ email: "other@example.com" });
    const otherBrowser = await login("other@example.com", PASSWORD);
    const apiToken = await createToken(ctxFor(user), { name: "Laptop" });
    expect((await userForToken(db, apiToken.key))?.id).toBe(user.id);

    const token = (await requestToken("sessions@example.com"))!;
    await resetPassword(db, token, { new_password1: NEW_PASSWORD, new_password2: NEW_PASSWORD });

    for (const browser of browsers) expect(await currentSession(cookieFrom(browser.headers))).toBeNull();
    expect((await currentSession(cookieFrom(otherBrowser.headers)))?.user.id).toBe(other.id);
    // On purpose: changing or resetting the password does not revoke tokens (API, MCP, extension).
    expect((await userForToken(db, apiToken.key))?.id).toBe(user.id);
  });

  it("is single-use, and a reset ends every other open link of the user", async () => {
    await userWithPassword({ email: "once@example.com" });
    const first = (await requestToken("once@example.com"))!;
    outbox.length = 0;
    const second = (await requestToken("once@example.com"))!;
    expect(second).not.toBe(first);
    await resetPassword(db, second, { new_password1: NEW_PASSWORD, new_password2: NEW_PASSWORD });

    for (const token of [first, second]) {
      expect(await resetTarget(db, token)).toBeNull();
      expect(
        await errorsOf(() => resetPassword(db, token, { new_password1: PASSWORD, new_password2: PASSWORD })),
      ).toEqual({ __all__: [RESET_LINK_INVALID] });
    }
    expect(await db.select().from(t.verifications)).toEqual([]);
  });

  it("refuses an expired, unknown or malformed link", async () => {
    const user = await userWithPassword({ email: "late@example.com" });
    const expired = await issueResetToken(db, user.id, new Date(Date.now() - (RESET_TOKEN_SECONDS + 1) * 1000));
    for (const token of [expired, "x".repeat(24), "../../etc", ""]) {
      expect(await resetTarget(db, token)).toBeNull();
      expect(
        await errorsOf(() => resetPassword(db, token, { new_password1: NEW_PASSWORD, new_password2: NEW_PASSWORD })),
      ).toEqual({ __all__: [RESET_LINK_INVALID] });
    }
    expect(await checkPassword(db, user.id, PASSWORD)).toBe(true);
  });

  it("refuses a link of a deactivated account", async () => {
    const user = await userWithPassword({ email: "gone@example.com" });
    const token = await issueResetToken(db, user.id);
    await db.update(t.users).set({ isActive: false }).where(eq(t.users.id, user.id));
    expect(await resetTarget(db, token)).toBeNull();
  });

  it("better-auth refuses a link spent in between (another tab), with the same message", async () => {
    const user = await userWithPassword({ email: "race@example.com" });
    const token = await issueResetToken(db, user.id);
    // Gone after the page's check, before better-auth spends it.
    const spent = vi.spyOn(await import("../src/lib/server/auth.ts").then((m) => m.getAuth().api), "resetPassword");
    spent.mockImplementationOnce(async () => {
      throw new (await import("better-auth/api")).APIError("BAD_REQUEST", { message: "Invalid token" });
    });
    expect(
      await errorsOf(() => resetPassword(db, token, { new_password1: NEW_PASSWORD, new_password2: NEW_PASSWORD })),
    ).toEqual({ __all__: [RESET_LINK_INVALID] });
    spent.mockRestore();
    expect(await checkPassword(db, user.id, PASSWORD)).toBe(true);
  });

  it("the page: a form for a good link, the way to a new one for a bad link; success goes to the login", async () => {
    const user = await userWithPassword({ email: "route@example.com" });
    const token = await issueResetToken(db, user.id);
    const headers: Record<string, string> = {};
    const setHeaders = (values: Record<string, string>) => Object.assign(headers, values);
    expect(await resetLoad({ params: { token }, setHeaders } as never)).toMatchObject({ invalid: "" });
    expect(headers).toEqual({ "referrer-policy": "strict-origin", "cache-control": "no-store" });
    expect(await resetLoad({ params: { token: "nope" }, setHeaders } as never)).toMatchObject({
      invalid: RESET_LINK_INVALID,
    });

    const post = (fields: Record<string, string>, cookies: Cookies) => ({
      request: new Request(`http://app.test/reset-password/${token}`, {
        method: "POST",
        body: new URLSearchParams(fields),
      }),
      params: { token },
      cookies,
    });
    const refused = fakeCookies();
    const failed = (await resetActions.default(
      post({ new_password1: "a", new_password2: "b" }, refused.cookies) as never,
    )) as unknown as { status: number; data: { values: Record<string, string> } };
    expect(failed.status).toBe(400);
    expect(failed.data.values).toEqual({}); // passwords are never sent back

    const browser = fakeCookies();
    browser.jar.set("jk.session_token", "old");
    await expect(
      resetActions.default(
        post({ new_password1: NEW_PASSWORD, new_password2: NEW_PASSWORD }, browser.cookies) as never,
      ),
    ).rejects.toMatchObject({ status: 303, location: "/login" });
    expect(browser.deleted).toContain("jk.session_token");
    expect(JSON.parse(browser.jar.get("flash")!)).toEqual([{ text: RESET_DONE, kind: "success" }]);
  });
});

describe("confirming the e-mail address", () => {
  it("a new account gets the mail; the link confirms the address, also when opened again", async () => {
    const inviter = await createUser();
    const userId = await register(db, inviter.id, {
      email: "neu@example.com",
      password1: PASSWORD,
      password2: PASSWORD,
      terms: "on",
    });
    const [created] = await db.select().from(t.users).where(eq(t.users.id, userId));
    expect(created?.emailVerified).toBe(false);
    // Signing in is not blocked.
    expect((await login("neu@example.com", PASSWORD)).userId).toBe(userId);

    await drain(sendVerification);
    const mail = outbox.find((sent) => sent.subject.startsWith("Bestätige"));
    expect(mail?.to).toBe("neu@example.com");
    expect(mail?.text).toContain("Der Link gilt 48 Stunden.");
    const token = linkToken(mail!.text, "verify-email");

    expect(await verifyEmail(token)).toBe(true);
    const [verified] = await db.select().from(t.users).where(eq(t.users.id, userId));
    expect(verified?.emailVerified).toBe(true);
    expect(await verifyEmail(token)).toBe(true);
  });

  it("refuses a forged, expired or outdated link", async () => {
    const user = await createUser({ email: "alt@example.com", emailVerified: false });
    const forged = await createEmailVerificationToken(
      "another-secret-of-32-characters!!",
      user.email,
      undefined,
      3600,
      {
        userId: String(user.id),
      },
    );
    expect(await verifyEmail(forged)).toBe(false);
    expect(await verifyEmail("not-a-token")).toBe(false);
    expect(await verifyEmail("")).toBe(false);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() - (VERIFY_TOKEN_SECONDS + 60) * 1000);
    const expired = await verificationToken(user.id, user.email);
    vi.useRealTimers();
    expect(await verifyEmail(expired)).toBe(false);

    // A link to the old address stops working once the address changed.
    const old = await verificationToken(user.id, user.email);
    await db.update(t.users).set({ email: "neu@example.com" }).where(eq(t.users.id, user.id));
    expect(await verifyEmail(old)).toBe(false);
    // Another account's id in the token does not confirm this address.
    const other = await createUser({ email: "other@example.com", emailVerified: false });
    const mixed = await createEmailVerificationToken(env.secretKey, other.email, undefined, 3600, {
      userId: String(user.id),
    });
    expect(await verifyEmail(mixed)).toBe(false);
    expect((await db.select({ v: t.users.emailVerified }).from(t.users)).map((row) => row.v)).toEqual([false, false]);
  });

  it("the page confirms and keeps the token to itself", async () => {
    const user = await createUser({ email: "page@example.com", emailVerified: false });
    const token = await verificationToken(user.id, user.email);
    const headers: Record<string, string> = {};
    const setHeaders = (values: Record<string, string>) => Object.assign(headers, values);
    expect(await verifyLoad({ params: { token }, setHeaders } as never)).toEqual({ verified: true });
    expect(headers["referrer-policy"]).toBe("strict-origin");
    expect(await verifyLoad({ params: { token: "kaputt" }, setHeaders } as never)).toEqual({ verified: false });
  });

  it("reports disabled delivery without queuing a resend", async () => {
    const user = await createUser({ emailVerified: false });
    const ready = vi.spyOn(env, "mailReady", "get").mockReturnValue(false);
    try {
      expect(await resendVerification(ctxFor(user))).toBe(VERIFICATION_UNAVAILABLE);
      await drain(sendVerification);
      expect(outbox).toEqual([]);
    } finally {
      ready.mockRestore();
    }
  });

  it("resends while unconfirmed; once confirmed there is nothing to send", async () => {
    const user = await createUser({ email: "again@example.com", emailVerified: false });
    expect(await resendVerification(ctxFor(user))).toBe(VERIFICATION_QUEUED);
    await drain(sendVerification);
    expect(outbox.map((mail) => mail.to)).toEqual(["again@example.com"]);

    await db.update(t.users).set({ emailVerified: true }).where(eq(t.users.id, user.id));
    expect(await resendVerification(ctxFor(user))).toBe(ALREADY_VERIFIED);
    // A job queued before the confirmation sends nothing either.
    await db.update(t.users).set({ emailVerified: false }).where(eq(t.users.id, user.id));
    await resendVerification(ctxFor(user));
    await db.update(t.users).set({ emailVerified: true }).where(eq(t.users.id, user.id));
    outbox.length = 0;
    await drain(sendVerification);
    expect(outbox).toEqual([]);
  });

  it("“E-Mail erneut senden” posts back to the page with a notice; never to another site", async () => {
    const user = await createUser({ email: "post@example.com", emailVerified: false });
    for (const [next, target] of [
      ["/jobs/7?tab=notizen", "/jobs/7?tab=notizen"],
      ["https://evil.example/", "/"],
      ["//evil.example/", "/"],
    ]) {
      const { cookies, jar } = fakeCookies();
      const url = new URL("http://app.test/verify-email");
      const request = new Request(url, { method: "POST", body: new URLSearchParams({ next: next! }) });
      await expect(
        resendPost({ request, url, cookies, locals: { user: ctxFor(user).user } } as never),
      ).rejects.toMatchObject({ status: 303, location: target });
      expect(JSON.parse(jar.get("flash")!)).toEqual([{ text: VERIFICATION_QUEUED, kind: "success" }]);
    }
    const url = new URL("http://app.test/verify-email");
    const request = new Request(url, { method: "POST", body: new URLSearchParams({ next: "/" }) });
    await expect(
      resendPost({ request, url, cookies: fakeCookies().cookies, locals: { user: null } } as never),
    ).rejects.toMatchObject({ status: 303, location: "/login?next=%2Fverify-email" });
  });

  it("the shell knows whether to show the notice", async () => {
    const unconfirmed = await createUser({ emailVerified: false });
    const confirmed = await createUser();
    expect((await shellData(ctxFor(unconfirmed))).emailVerified).toBe(false);
    expect((await shellData(ctxFor(confirmed))).emailVerified).toBe(true);
    const event = {
      locals: { user: ctxFor(unconfirmed).user },
      url: new URL("http://app.test/"),
      cookies: fakeCookies().cookies,
      depends: () => {},
    };
    expect((await appLayoutLoad(event as never)).emailVerified).toBe(false);
  });

  it("a changed address must be confirmed again; reset links to the old one stop working", async () => {
    const user = await userWithPassword({ email: "vorher@example.com" });
    const resetLink = await issueResetToken(db, user.id);
    expect(await changeEmail(ctxFor(user), { email: "vorher@example.com", password: PASSWORD })).toBe(false);
    expect(await resetTarget(db, resetLink)).not.toBeNull();

    expect(await changeEmail(ctxFor(user), { email: "Nachher@example.com", password: PASSWORD })).toBe(true);
    const [row] = await db.select().from(t.users).where(eq(t.users.id, user.id));
    expect(row).toMatchObject({ email: "nachher@example.com", emailVerified: false });
    expect(await resetTarget(db, resetLink)).toBeNull();

    await drain(sendVerification);
    expect(outbox.map((mail) => mail.to)).toEqual(["nachher@example.com"]);
    expect(await verifyEmail(linkToken(outbox[0]!.text, "verify-email"))).toBe(true);
    const [after] = await db.select().from(t.users).where(eq(t.users.id, user.id));
    expect(after?.emailVerified).toBe(true);
  });
});

describe("E2E_MAIL_OUTBOX", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is off when unset, applies on an end-to-end database and refuses anywhere else", () => {
    vi.stubEnv("E2E_MAIL_OUTBOX", "");
    expect(env.e2eMailOutbox).toBeUndefined();
    vi.stubEnv("E2E_MAIL_OUTBOX", "/tmp/mails.jsonl");
    vi.stubEnv("POSTGRES_DB", "jobklickit_e2e");
    expect(env.e2eMailOutbox).toBe("/tmp/mails.jsonl");
    vi.stubEnv("POSTGRES_DB", "jobtracker");
    expect(() => env.e2eMailOutbox).toThrow(/end-to-end tests only/);
  });
});
