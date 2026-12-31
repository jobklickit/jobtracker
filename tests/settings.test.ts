// The settings page and its satellites: account changes, preferences, tokens, export, deletion, feedback, the
// extension connect flow.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Cookies } from "@sveltejs/kit";
import { eq } from "drizzle-orm";
import { strFromU8, unzipSync } from "fflate";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import * as t from "../src/lib/server/db/schema/index.ts";
import { NotFoundError, ValidationError } from "../src/lib/server/errors.ts";
import { checkPassword, setPassword } from "../src/lib/server/features/accounts/credentials.ts";
import { exportArchive, exportData, exportFileName } from "../src/lib/server/features/accounts/export.ts";
import {
  changeEmail,
  changePassword,
  deleteAccount,
  rotateCalendarFeed,
  rotateInviteKey,
  saveAutomation,
  saveNotifications,
  settingsPage,
} from "../src/lib/server/features/accounts/settings.ts";
import {
  connectExtension,
  createToken,
  hashTokenKey,
  listTokens,
  revokeToken,
} from "../src/lib/server/features/accounts/tokens.ts";
import { localPath, mailFeedback, sendFeedback } from "../src/lib/server/features/feedback/feedback.ts";
import { outbox } from "../src/lib/server/features/notifications/mail.ts";
import { feedToken, readFeedToken } from "../src/lib/server/features/planner/feed.ts";
import { drain, stopBoss } from "../src/lib/server/queue/boss.ts";
import { actions as connectActions } from "../src/routes/(app)/extension/connect/+page.server.ts";
import { actions as feedbackActions, load as feedbackLoad } from "../src/routes/(app)/feedback/+page.server.ts";
import { GET as exportGet } from "../src/routes/(app)/settings/export/+server.ts";
import { actions as settingsActions, load as settingsLoad } from "../src/routes/(app)/settings/+page.server.ts";
import { createJob, createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();
afterAll(() => stopBoss({ graceful: false }));

const PASSWORD = "richtig-gutes-pw-42";

async function userWithPassword(overrides: Parameters<typeof createUser>[0] = {}) {
  const user = await createUser(overrides);
  await setPassword(db, user.id, PASSWORD);
  return user;
}

/** Runs `fn` and returns the ValidationError's fields (fails when nothing is thrown). */
async function fieldErrors(fn: () => Promise<unknown>): Promise<Record<string, string[]>> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof ValidationError) return error.fields;
    throw error;
  }
  throw new Error("expected a ValidationError");
}

function withEnv(values: Record<string, string | undefined>) {
  const before: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(values)) {
    before[name] = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  return () => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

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

/** A page action's event: a form POST by `user` (or signed out) to `path`. */
function actionEvent(user: Awaited<ReturnType<typeof createUser>> | null, path: string, fields = {}, token?: string) {
  const url = new URL(`http://app.test${path}`);
  const body = new URLSearchParams(fields as Record<string, string>);
  return {
    request: new Request(url, { method: "POST", body }),
    url,
    cookies: fakeCookies(),
    locals: { user: user ? ctxFor(user).user : null, session: token ? { token } : null },
    setHeaders: () => {},
  };
}

describe("calendar feed link", () => {
  it("signs in the fixed format, so old links keep working", () => {
    const restore = withEnv({ APP_SECRET_KEY: "test-secret" });
    try {
      // Computed independently for "42:0123…" with the secret "test-secret".
      const token = feedToken(42, "01234567-89ab-cdef-0123-456789abcdef");
      expect(token).toBe("42:0123456789abcdef0123456789abcdef:jSxg0aHONCs9W5cV4VPHRYZmdwOWYxCb-KsXvR0q49c");
      expect(readFeedToken(token)).toEqual({ userId: 42, version: "0123456789abcdef0123456789abcdef" });
      expect(readFeedToken(token.replace("42:", "43:"))).toBeNull();
      expect(readFeedToken("garbage")).toBeNull();
    } finally {
      restore();
    }
  });
});

describe("settings page", () => {
  it("shows the user's own data only, with defaults when there is no profile yet", async () => {
    const user = await userWithPassword({ email: "ada@example.com" });
    const other = await createUser();
    await createUser({ invitedById: user.id });
    await createToken(ctxFor(other), { name: "fremd" });
    const mine = await createToken(ctxFor(user), { name: "Laptop" });

    const page = await settingsPage(ctxFor(user));
    expect(page.email).toBe("ada@example.com");
    expect(page.invitees).toBe(1);
    expect(page.preferences).toEqual({
      aiParsing: true,
      aiMatching: true,
      detailedSteps: true,
      followUpDays: 14,
      weeklyEmail: false,
      dailyEmail: false,
    });
    expect(page.tokens.map((token) => [token.id, token.name, token.hint])).toEqual([
      [mine.id, "Laptop", mine.key.slice(-4)],
    ]);
    expect(readFeedToken(page.feedToken)?.userId).toBe(user.id);
    expect(JSON.stringify(page)).not.toContain(mine.key);
  });

  it("builds the links from the request's origin", async () => {
    const user = await userWithPassword();
    const url = new URL("http://app.test/settings");
    const data = await settingsLoad({ locals: { user: ctxFor(user).user, session: null }, url } as never);
    expect(data.inviteUrl).toMatch(/^http:\/\/app\.test\/invite\/[\w-]{16}$/);
    expect(data.feedUrl).toMatch(/^http:\/\/app\.test\/kalender\/\d+:[0-9a-f]{32}:[\w-]+\.ics$/);
    expect(data.webcalUrl).toBe(data.feedUrl.replace("http://", "webcal://"));
    expect(data.mcpUrl).toBe("http://app.test/mcp");
    expect(data.docsUrl).toMatch(/\/docs\/ki-assistenten\/$/);
  });
});

describe("e-mail change", () => {
  it("needs the current password and a free address, case-insensitively", async () => {
    const user = await userWithPassword();
    await createUser({ email: "Belegt@Example.com" });
    await createUser({ email: "AUCH@example.com" });

    expect(
      await fieldErrors(() => changeEmail(ctxFor(user), { email: "neu@example.com", password: "falsch" })),
    ).toEqual({
      password: ["Das Passwort stimmt nicht."],
    });
    for (const taken of ["belegt@example.com", "auch@EXAMPLE.com"])
      expect(await fieldErrors(() => changeEmail(ctxFor(user), { email: taken, password: PASSWORD }))).toEqual({
        email: ["Diese E-Mail gehört schon zu einem anderen Konto."],
      });
    expect(await fieldErrors(() => changeEmail(ctxFor(user), { email: "kaputt", password: "" }))).toEqual({
      email: ["Bitte gültige E-Mail-Adresse eingeben."],
      password: ["Dieses Feld ist zwingend erforderlich."],
    });
  });

  it("changes the e-mail, lower-cased; its own current address is not taken", async () => {
    const user = await userWithPassword({ email: "alt@example.com" });
    await changeEmail(ctxFor(user), { email: "alt@example.com", password: PASSWORD });
    await changeEmail(ctxFor(user), { email: " Neu@Example.com ", password: PASSWORD });
    const [row] = await db.select().from(t.users).where(eq(t.users.id, user.id));
    expect(row?.email).toBe("neu@example.com");
  });
});

describe("password change", () => {
  it("reports the messages: wrong old password, mismatch, the password rules", async () => {
    const user = await userWithPassword({ email: "ada.lovelace@example.com", firstName: "Ada" });
    const ctx = ctxFor(user);
    expect(
      await fieldErrors(() => changePassword(ctx, { old_password: "falsch", new_password1: "x", new_password2: "y" })),
    ).toEqual({
      old_password: ["Das alte Passwort war falsch. Bitte neu eingeben."],
      new_password2: ["Die beiden Passwörter sind nicht identisch."],
    });
    expect(
      await fieldErrors(() =>
        changePassword(ctx, { old_password: PASSWORD, new_password1: "12345", new_password2: "12345" }),
      ),
    ).toEqual({
      new_password2: [
        "Dieses Passwort ist zu kurz. Es muss mindestens 10 Zeichen enthalten.",
        "Dieses Passwort ist zu üblich.",
        "Dieses Passwort ist komplett numerisch.",
      ],
    });
    const similar = "ada.lovelace@example.co";
    expect(
      await fieldErrors(() =>
        changePassword(ctx, { old_password: PASSWORD, new_password1: similar, new_password2: similar }),
      ),
    ).toEqual({ new_password2: ["Das Passwort ist zu ähnlich zu E-Mail-Adresse."] });
    expect(await checkPassword(db, user.id, PASSWORD)).toBe(true);
  });

  it("sets the password, renews the calendar link and ends the other sessions", async () => {
    const user = await userWithPassword();
    const other = await createUser();
    const expiresAt = new Date(Date.now() + 86_400_000);
    await db.insert(t.sessions).values([
      { token: "this-browser", userId: user.id, expiresAt },
      { token: "phone", userId: user.id, expiresAt },
      { token: "someone-else", userId: other.id, expiresAt },
    ]);
    const [before] = await db.select().from(t.users).where(eq(t.users.id, user.id));
    const next = "ein-ganz-neues-passwort";
    await changePassword(
      ctxFor(user),
      { old_password: PASSWORD, new_password1: next, new_password2: next },
      { keepSession: "this-browser" },
    );
    expect(await checkPassword(db, user.id, next)).toBe(true);
    expect(await checkPassword(db, user.id, PASSWORD)).toBe(false);
    const [after] = await db.select().from(t.users).where(eq(t.users.id, user.id));
    expect(after?.calendarFeedVersion).not.toBe(before?.calendarFeedVersion);
    const left = await db.select({ token: t.sessions.token }).from(t.sessions);
    expect(left.map((row) => row.token).sort()).toEqual(["someone-else", "this-browser"]);
  });

  it("answers the page action with the notice and passes the current session on", async () => {
    const user = await userWithPassword();
    await db.insert(t.sessions).values([
      { token: "current", userId: user.id, expiresAt: new Date(Date.now() + 86_400_000) },
      { token: "old", userId: user.id, expiresAt: new Date(Date.now() + 86_400_000) },
    ]);
    const next = "ein-ganz-neues-passwort";
    const event = actionEvent(
      user,
      "/settings?/password",
      { op: "password", old_password: PASSWORD, new_password1: next, new_password2: next },
      "current",
    );
    expect(await settingsActions.password(event as never)).toEqual({
      op: "password",
      notice: "Passwort geändert. Dein Kalender-Link wurde erneuert.",
    });
    expect((await db.select().from(t.sessions)).map((row) => row.token)).toEqual(["current"]);
  });
});

describe("preferences", () => {
  it("saves the automation switches; a missing switch is off", async () => {
    const user = await userWithPassword();
    await saveAutomation(ctxFor(user), { ai_parsing: "on" });
    expect((await settingsPage(ctxFor(user))).preferences).toMatchObject({
      aiParsing: true,
      aiMatching: false,
      detailedSteps: false,
    });
  });

  it("saves the reminders; without mail the mail switches keep their value", async () => {
    const user = await userWithPassword();
    const other = await createUser();
    await saveNotifications(ctxFor(user), { follow_up_days: "21", weekly_email: "on" });
    expect((await settingsPage(ctxFor(user))).preferences).toMatchObject({
      followUpDays: 21,
      weeklyEmail: true,
      dailyEmail: false,
    });
    expect((await settingsPage(ctxFor(other))).preferences.followUpDays).toBe(14);

    expect(await fieldErrors(() => saveNotifications(ctxFor(user), { follow_up_days: "7" }))).toEqual({
      follow_up_days: ["Bitte eine gültige Auswahl treffen. Dies ist keine gültige Auswahl."],
    });

    const restore = withEnv({
      APP_DEBUG: "0",
      EMAIL_HOST: undefined,
      APP_SECRET_KEY: "k3VbQ9xN2mT7pL4wR8yZ1cF6hJ0dS5gA",
    });
    try {
      expect((await settingsPage(ctxFor(user))).mailReady).toBe(false);
      await saveNotifications(ctxFor(user), { follow_up_days: "0" });
    } finally {
      restore();
    }
    expect((await settingsPage(ctxFor(user))).preferences).toMatchObject({ followUpDays: 0, weeklyEmail: true });
  });

  it("renews the invite link and the calendar link", async () => {
    const user = await userWithPassword();
    const before = await settingsPage(ctxFor(user));
    const key = await rotateInviteKey(ctxFor(user));
    await rotateCalendarFeed(ctxFor(user));
    const after = await settingsPage(ctxFor(user));
    expect(after.inviteKey).toBe(key);
    expect(after.inviteKey).not.toBe(before.inviteKey);
    expect(after.feedToken).not.toBe(before.feedToken);
  });
});

describe("API tokens", () => {
  it("issues a key once and stores only its hash and last four characters", async () => {
    const user = await userWithPassword();
    const token = await createToken(ctxFor(user), { name: "  Claude  " });
    expect(token.key).toMatch(/^[\w-]{43}$/);
    expect(token.name).toBe("Claude");
    const [row] = await db.select().from(t.apiTokens).where(eq(t.apiTokens.id, token.id));
    expect(row?.keyHash).toBe(hashTokenKey(token.key));
    expect(row?.hint).toBe(token.key.slice(-4));
    expect(JSON.stringify(row)).not.toContain(token.key);
  });

  it("checks the name", async () => {
    const user = await userWithPassword();
    expect(await fieldErrors(() => createToken(ctxFor(user), { name: " " }))).toEqual({
      name: ["Dieses Feld ist zwingend erforderlich."],
    });
    expect(await fieldErrors(() => createToken(ctxFor(user), { name: "x".repeat(61) }))).toEqual({
      name: ["Bitte sicherstellen, dass der Wert aus höchstens 60 Zeichen besteht. (Er besteht aus 61 Zeichen.)"],
    });
  });

  it("revokes only the user's own tokens; someone else's is not found", async () => {
    const user = await userWithPassword();
    const other = await createUser();
    const foreign = await createToken(ctxFor(other), { name: "fremd" });
    const mine = await createToken(ctxFor(user), { name: "meins" });
    await expect(revokeToken(ctxFor(user), { id: String(foreign.id) })).rejects.toBeInstanceOf(NotFoundError);
    expect(await fieldErrors(() => revokeToken(ctxFor(user), { id: "abc" }))).toEqual({ id: ["Ungültiger Token."] });
    expect(await revokeToken(ctxFor(user), { id: String(mine.id) })).toBe(mine.id);
    expect(await listTokens(ctxFor(user))).toEqual([]);
    expect(await listTokens(ctxFor(other))).toHaveLength(1);
  });

  it("answers the page actions: the new key once, the revoked id, 404 for a foreign token", async () => {
    const user = await userWithPassword();
    const other = await createUser();
    const foreign = await createToken(ctxFor(other), { name: "fremd" });
    const created = (await settingsActions.token(
      actionEvent(user, "/settings?/token", { op: "token", name: "Laptop" }) as never,
    )) as { op: string; newToken: { id: number; key: string } };
    expect(created.op).toBe("token");
    expect(created.newToken.key).toHaveLength(43);
    const failed = (await settingsActions.token(
      actionEvent(user, "/settings?/token", { op: "token", name: "" }) as never,
    )) as unknown as { status: number; data: { errors: unknown; values: unknown } };
    expect(failed.status).toBe(400);
    expect(failed.data).toEqual({
      errors: { name: ["Dieses Feld ist zwingend erforderlich."] },
      values: { op: "token", name: "" },
    });
    await expect(
      settingsActions.revoke(actionEvent(user, "/settings?/revoke", { op: "revoke", id: foreign.id }) as never),
    ).rejects.toMatchObject({ status: 404 });
    expect(
      await settingsActions.revoke(
        actionEvent(user, "/settings?/revoke", { op: "revoke", id: created.newToken.id }) as never,
      ),
    ).toEqual({ op: "revoke", notice: "Token gelöscht", revoked: created.newToken.id });
  });
});

describe("extension connect", () => {
  it("issues a token named Browser-Erweiterung and hands the key to the page", async () => {
    const user = await userWithPassword();
    const result = (await connectActions.default(actionEvent(user, "/extension/connect") as never)) as {
      key: string;
    };
    expect(result.key).toMatch(/^[\w-]{43}$/);
    const [row] = await db.select().from(t.apiTokens).where(eq(t.apiTokens.userId, user.id));
    expect(row?.name).toBe("Browser-Erweiterung");
    expect(row?.keyHash).toBe(hashTokenKey(result.key));
    expect((await connectExtension(ctxFor(user))).name).toBe("Browser-Erweiterung");
  });

  it("sends a signed-out browser to the login and back", async () => {
    await expect(connectActions.default(actionEvent(null, "/extension/connect") as never)).rejects.toMatchObject({
      status: 303,
      location: "/login?next=%2Fextension%2Fconnect",
    });
  });
});

describe("data export", () => {
  let uploads: string;
  let restore: () => void;
  beforeEach(async () => {
    uploads = await mkdtemp(join(tmpdir(), "jk-uploads-"));
    restore = withEnv({ UPLOADS_DIR: uploads });
  });
  afterEach(async () => {
    restore();
    await rm(uploads, { recursive: true, force: true });
  });

  it("exports the old keys with only the user's rows, the AI key hidden, and the CV", async () => {
    const user = await userWithPassword({ firstName: "Ada", lastName: "Lovelace" });
    const other = await createUser();
    const job = await createJob(user, { title: "Meine Stelle" });
    await createJob(other, { title: "Fremde Stelle" });
    await db.insert(t.contacts).values({ jobId: job.id, name: "Frau Chefin" });
    await db.insert(t.notes).values({ ownerId: user.id, jobId: job.id, text: "Notiz" });
    await db.insert(t.llmSettings).values({ userId: user.id, provider: "mistral", model: "small", apiKey: "geheim" });
    await mkdir(join(uploads, "cv", String(user.id)), { recursive: true });
    await writeFile(join(uploads, "cv", String(user.id), "lebenslauf ada.pdf"), "%PDF-1.4 ada");
    await db.insert(t.profiles).values({ userId: user.id, city: "Berlin", cvPath: `cv/${user.id}/lebenslauf ada.pdf` });

    const data = (await exportData(ctxFor(user))) as Record<string, unknown>;
    expect(Object.keys(data)).toEqual([
      "account",
      "profile",
      "listing_feedback",
      "experience",
      "education",
      "jobs",
      "snapshots",
      "analyses",
      "analysis_results",
      "imports",
      "notes",
      "interview_items",
      "interview_rounds",
      "actions",
      "contacts",
      "cover_letters",
      "cover_letter_versions",
      "tailored_cvs",
      "document_requests",
      "ai_settings",
      "ai_allowance",
      "ai_usage",
    ]);
    expect(data.account).toMatchObject({
      email: user.email,
      username: user.email,
      first_name: "Ada",
      last_name: "Lovelace",
    });
    const jobs = data.jobs as { model: string; pk: number; fields: Record<string, unknown> }[];
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ model: "jobs.job", pk: job.id, fields: { owner: user.id, title: "Meine Stelle" } });
    expect(jobs[0]!.fields).not.toHaveProperty("id");
    expect(data.contacts).toMatchObject([{ model: "jobs.contact", fields: { job: job.id, name: "Frau Chefin" } }]);
    expect(data.ai_settings).toMatchObject([{ fields: { api_key: "(gespeichert, nicht exportiert)" } }]);
    expect(JSON.stringify(data)).not.toContain("geheim");
    expect(JSON.stringify(data)).not.toContain("Fremde Stelle");

    const files = unzipSync(await exportArchive(ctxFor(user)));
    expect(Object.keys(files).sort()).toEqual(["daten.json", "lebenslauf/lebenslauf ada.pdf"]);
    expect(strFromU8(files["lebenslauf/lebenslauf ada.pdf"]!)).toBe("%PDF-1.4 ada");
    const json = strFromU8(files["daten.json"]!);
    expect(json).toContain('\n  "account": {');
    expect(json).toMatch(/"date_joined": "\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z"/);
  });

  it("leaves the CV out when the file is missing or outside the uploads volume", async () => {
    const user = await userWithPassword();
    await db.insert(t.profiles).values({ userId: user.id, cvPath: "../../etc/passwd" });
    expect(Object.keys(unzipSync(await exportArchive(ctxFor(user))))).toEqual(["daten.json"]);
  });

  it("downloads as jobklickit-daten-<date>.zip, uncached, signed in only", async () => {
    expect(exportFileName(new Date("2026-12-31T23:30:00Z"))).toBe("jobklickit-daten-2027-01-01.zip");
    const user = await userWithPassword();
    const url = new URL("http://app.test/settings/export");
    const response = await exportGet({ locals: { user: ctxFor(user).user, session: null }, url } as never);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-disposition")).toMatch(
      /^attachment; filename="jobklickit-daten-\d{4}-\d\d-\d\d\.zip"$/,
    );
    expect(Object.keys(unzipSync(new Uint8Array(await response.arrayBuffer())))).toEqual(["daten.json"]);
    await expect(exportGet({ locals: { user: null, session: null }, url } as never)).rejects.toMatchObject({
      status: 303,
      location: "/login?next=%2Fsettings%2Fexport",
    });
  });
});

describe("account deletion", () => {
  let uploads: string;
  let restore: () => void;
  beforeEach(async () => {
    uploads = await mkdtemp(join(tmpdir(), "jk-uploads-"));
    restore = withEnv({ UPLOADS_DIR: uploads });
  });
  afterEach(async () => {
    restore();
    await rm(uploads, { recursive: true, force: true });
  });

  it("needs the password", async () => {
    const user = await userWithPassword();
    expect(await fieldErrors(() => deleteAccount(ctxFor(user), { password: "falsch" }))).toEqual({
      password: ["Das Passwort stimmt nicht."],
    });
    expect(await fieldErrors(() => deleteAccount(ctxFor(user), {}))).toEqual({
      password: ["Dieses Feld ist zwingend erforderlich."],
    });
  });

  it("deletes the user with everything they own, their sessions and their CV file", async () => {
    const user = await userWithPassword();
    const other = await userWithPassword();
    await createJob(user);
    await createJob(other);
    await createToken(ctxFor(user), { name: "weg" });
    await db.insert(t.sessions).values({ token: "s", userId: user.id, expiresAt: new Date(Date.now() + 86_400_000) });
    const cv = join(uploads, "cv", String(user.id), "cv.pdf");
    await mkdir(join(uploads, "cv", String(user.id)), { recursive: true });
    await writeFile(cv, "x");
    await db.insert(t.profiles).values({ userId: user.id, cvPath: `cv/${user.id}/cv.pdf` });

    const event = actionEvent(user, "/settings?/delete", { op: "delete", password: PASSWORD });
    await expect(settingsActions.delete(event as never)).rejects.toMatchObject({ status: 303, location: "/" });
    expect(event.cookies.get("flash")).toContain("Dein Konto und alle Daten sind gelöscht.");

    expect(await db.select().from(t.users).where(eq(t.users.id, user.id))).toEqual([]);
    expect(await db.select().from(t.jobs).where(eq(t.jobs.ownerId, user.id))).toEqual([]);
    expect(await db.select().from(t.apiTokens)).toEqual([]);
    expect(await db.select().from(t.sessions)).toEqual([]);
    expect(await db.select().from(t.authAccounts).where(eq(t.authAccounts.userId, user.id))).toEqual([]);
    await expect(readFile(cv)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await db.select().from(t.jobs).where(eq(t.jobs.ownerId, other.id))).toHaveLength(1);
  });

  it("keeps the account and answers 400 with the message when the password is wrong", async () => {
    const user = await userWithPassword();
    const result = (await settingsActions.delete(
      actionEvent(user, "/settings?/delete", { op: "delete", password: "falsch" }) as never,
    )) as unknown as { status: number; data: { errors: unknown; values: unknown } };
    expect(result.status).toBe(400);
    expect(result.data).toEqual({ errors: { password: ["Das Passwort stimmt nicht."] }, values: { op: "delete" } });
    expect(await db.select().from(t.users).where(eq(t.users.id, user.id))).toHaveLength(1);
  });
});

describe("feedback", () => {
  it("keeps only local paths to return to", () => {
    expect(localPath("/jobs/4?tab=x")).toBe("/jobs/4?tab=x");
    for (const bad of ["https://evil.example/", "//evil.example", "/\\evil.example", "\\\\evil", "jobs", "/\t/evil"])
      expect(localPath(bad)).toBe("");
    expect(localPath(`/${"a".repeat(600)}`)).toHaveLength(500);
    expect(feedbackLoad({ url: new URL("http://app.test/feedback?seite=%2F%2Fevil") } as never)).toEqual({ page: "" });
    expect(feedbackLoad({ url: new URL("http://app.test/feedback?seite=%2Fprofile") } as never)).toEqual({
      page: "/profile",
    });
  });

  it("stores the text with the page and mails the operator when configured", async () => {
    outbox.length = 0;
    const user = await userWithPassword({ email: "ada@example.com" });
    const restore = withEnv({ FEEDBACK_EMAIL: "team@example.com" });
    try {
      expect(await sendFeedback(ctxFor(user), { text: "  Super App  ", page: "/profile" })).toEqual({
        redirect: "/profile",
      });
      await drain(mailFeedback);
    } finally {
      restore();
    }
    const [row] = await db.select().from(t.feedback);
    expect(row).toMatchObject({ userId: user.id, text: "Super App", page: "/profile" });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({
      to: "team@example.com",
      subject: "Feedback von ada@example.com",
      text: "Seite: /profile\n\nSuper App",
    });
  });

  it("sends no mail without FEEDBACK_EMAIL and goes to Start without a page", async () => {
    outbox.length = 0;
    const user = await userWithPassword();
    const restore = withEnv({ FEEDBACK_EMAIL: undefined });
    try {
      expect(await sendFeedback(ctxFor(user), { text: "Hallo", page: "https://evil.example" })).toEqual({
        redirect: "/",
      });
      expect(await drain(mailFeedback)).toBe(0);
    } finally {
      restore();
    }
    expect(outbox).toEqual([]);
  });

  it("checks the text like the old endpoint", async () => {
    const user = await userWithPassword();
    expect(await fieldErrors(() => sendFeedback(ctxFor(user), { text: "   " }))).toEqual({
      text: ["Dieses Feld darf nicht leer sein."],
    });
    expect(await fieldErrors(() => sendFeedback(ctxFor(user), { text: "x".repeat(2001) }))).toEqual({
      text: ["Stelle sicher, dass dieses Feld nicht mehr als 2000 Zeichen lang ist."],
    });
  });

  it("flashes the thanks and returns to the page from the action", async () => {
    const user = await userWithPassword();
    const event = actionEvent(user, "/feedback", { text: "Gut", page: "/notizen" });
    await expect(feedbackActions.default(event as never)).rejects.toMatchObject({ status: 303, location: "/notizen" });
    expect(event.cookies.get("flash")).toContain("Danke für dein Feedback!");
  });
});
