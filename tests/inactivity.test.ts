// Inactivity deletion and the
// account schedules.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "../src/lib/server/db/schema/index.ts";
import { deleteInactive, INACTIVE_DAYS } from "../src/lib/server/features/accounts/inactivity.ts";
import { cleanExpiredSessions, deleteInactiveAccounts } from "../src/lib/server/features/accounts/tasks.ts";
import { drain, enqueue, stopBoss } from "../src/lib/server/queue/boss.ts";
import { createJob, createUser, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();
afterAll(() => stopBoss({ graceful: false }));

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(join(tmpdir(), "jobklickit-uploads-"));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});

const DAY = 24 * 60 * 60 * 1000;
const now = new Date("2026-12-10T12:00:00Z");
const cutoff = new Date(now.getTime() - INACTIVE_DAYS * DAY);
const before = new Date(cutoff.getTime() - 1);
const long = new Date(now.getTime() - 600 * DAY);

/** A user inactive since `long` unless `overrides` says otherwise. */
function inactiveUser(overrides: Partial<typeof schema.users.$inferInsert> = {}) {
  return createUser({ createdAt: long, lastLogin: long, ...overrides });
}

async function remaining() {
  return (await db.select({ id: schema.users.id }).from(schema.users)).map((row) => row.id).sort((a, b) => a - b);
}

describe("inactivity deletion", () => {
  it("deletes after 548 days without login, job change or AI use", async () => {
    expect(INACTIVE_DAYS).toBe(548);
    const gone = await inactiveUser();
    const neverLoggedIn = await inactiveUser({ lastLogin: null });
    const kept = await createUser();
    expect(await deleteInactive(db, { now })).toEqual([gone.id, neverLoggedIn.id]);
    expect(await remaining()).toEqual([kept.id]);
  });

  it("excludes staff and superusers", async () => {
    const staff = await inactiveUser({ isStaff: true });
    const superuser = await inactiveUser({ isSuperuser: true });
    expect(await deleteInactive(db, { now })).toEqual([]);
    expect(await remaining()).toEqual([staff.id, superuser.id]);
  });

  it("keeps accounts with a login, a saved or changed job, or unblocked AI use since the cutoff", async () => {
    const login = await inactiveUser({ lastLogin: cutoff });
    const job = await inactiveUser();
    await createJob(job, { updatedAt: cutoff });
    const ai = await inactiveUser();
    await db.insert(schema.aiUsage).values({ userId: ai.id, createdAt: cutoff });
    const extensionOnly = await inactiveUser();
    await createJob(extensionOnly); // saved today with a token: no web login
    expect(await deleteInactive(db, { now })).toEqual([]);
    expect(await remaining()).toEqual([login.id, job.id, ai.id, extensionOnly.id]);
  });

  it("ignores old activity and AI requests a limit refused", async () => {
    const oldJob = await inactiveUser();
    await createJob(oldJob, { updatedAt: before });
    const blocked = await inactiveUser();
    await db.insert(schema.aiUsage).values([
      { userId: blocked.id, createdAt: now, blocked: "Stundenlimit erreicht" },
      { userId: blocked.id, createdAt: before },
    ]);
    expect(await deleteInactive(db, { now })).toEqual([oldJob.id, blocked.id]);
    expect(await db.select().from(schema.jobs)).toEqual([]);
    expect(await db.select().from(schema.aiUsage)).toEqual([]);
  });

  it("draws the line at exactly 548 days: joined at the cutoff stays, a millisecond earlier goes", async () => {
    const atCutoff = await inactiveUser({ createdAt: cutoff, lastLogin: null });
    const justBefore = await inactiveUser({ createdAt: before, lastLogin: before });
    expect(await deleteInactive(db, { now })).toEqual([justBefore.id]);
    expect(await remaining()).toEqual([atCutoff.id]);
  });

  it("only lists them in a dry run", async () => {
    const gone = await inactiveUser();
    expect(await deleteInactive(db, { now, dryRun: true })).toEqual([gone.id]);
    expect(await remaining()).toEqual([gone.id]);
  });

  it("removes the CV file and leaves other users' files alone", async () => {
    const gone = await inactiveUser();
    const kept = await createUser();
    for (const user of [gone, kept]) {
      await mkdir(join(uploads, "cv", String(user.id)), { recursive: true });
      await writeFile(join(uploads, "cv", String(user.id), "lebenslauf.pdf"), "%PDF");
      await db.insert(schema.profiles).values({ userId: user.id, cvPath: `cv/${user.id}/lebenslauf.pdf` });
    }
    expect(await deleteInactive(db, { now })).toEqual([gone.id]);
    expect(existsSync(join(uploads, "cv", String(gone.id)))).toBe(false);
    expect(existsSync(join(uploads, "cv", String(kept.id), "lebenslauf.pdf"))).toBe(true);
    expect(await db.select({ userId: schema.profiles.userId }).from(schema.profiles)).toEqual([{ userId: kept.id }]);
  });
});

describe("schedules", () => {
  it("runs the inactivity deletion daily at 04:00 and logs only the count and ids", async () => {
    expect(deleteInactiveAccounts.cron).toBe("0 4 * * *");
    const gone = await inactiveUser({ email: "secret@example.com" });
    const kept = await createUser();
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    await enqueue(deleteInactiveAccounts, {}, { key: "test" });
    expect(await drain(deleteInactiveAccounts)).toBe(1);
    expect(info.mock.calls).toEqual([[`Deleted 1 inactive accounts: ${gone.id}`]]);
    info.mockRestore();
    expect(await remaining()).toEqual([kept.id]);
  });

  it("removes expired sessions daily", async () => {
    expect(cleanExpiredSessions.cron).toBe("30 3 * * *");
    const user = await createUser();
    await db.insert(schema.sessions).values([
      { token: "expired", userId: user.id, expiresAt: new Date(Date.now() - 1000) },
      { token: "valid", userId: user.id, expiresAt: new Date(Date.now() + DAY) },
    ]);
    await enqueue(cleanExpiredSessions, {}, { key: "test" });
    expect(await drain(cleanExpiredSessions)).toBe(1);
    expect((await db.select().from(schema.sessions)).map((row) => row.token)).toEqual(["valid"]);
  });
});

describe("scripts/delete-inactive.ts", () => {
  const run = promisify(execFile);
  const script = (...args: string[]) =>
    run("bun", ["scripts/delete-inactive.ts", ...args], { cwd: join(import.meta.dirname, ".."), env: process.env });

  it("lists with --dry-run, then deletes", async () => {
    const gone = await createUser({ createdAt: new Date(Date.now() - 600 * DAY) });
    const kept = await createUser();
    expect((await script("--dry-run")).stdout).toBe(`would delete user ${gone.id}\n`);
    expect(await remaining()).toEqual([gone.id, kept.id]);
    expect((await script()).stdout).toBe(`deleted user ${gone.id}\n`);
    expect(await remaining()).toEqual([kept.id]);
  });

  it("refuses unknown arguments", async () => {
    await expect(script("--dryrun")).rejects.toMatchObject({ code: 2 });
  });
});
