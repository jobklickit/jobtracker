// The calendar subscription `/kalender/<token>.ics`.
// The document is compared with a feed
// recorded from the old code (tests/fixtures/calendar.json): UIDs, escaping and folding must stay identical so
// subscribed calendars update their events instead of duplicating them.
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobActions, users } from "../src/lib/server/db/schema/index.ts";
import { sign } from "../src/lib/server/features/notifications/signing.ts";
import { calendar, fold, icsText, type FeedTask } from "../src/lib/server/features/planner/calendar.ts";
import { feedToken } from "../src/lib/server/features/planner/feed.ts";
import { GET } from "../src/routes/kalender/[token].ics/+server.ts";
import { createJob, createUser, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

const vectors = JSON.parse(readFileSync(new URL("./fixtures/calendar.json", import.meta.url), "utf8")) as {
  host: string;
  origin: string;
  now: string;
  actions: {
    id: number;
    title: string;
    jobId: number | null;
    company: string | null;
    jobTitle: string | null;
    dueDate: string | null;
    dueTime: string | null;
    completed: boolean;
  }[];
  body: string;
  folds: Record<string, string>;
  texts: Record<string, string>;
  feedTokens: { userId: number; version: string; token: string }[];
};

let secret: string | undefined;
beforeAll(() => {
  secret = process.env.APP_SECRET_KEY;
  process.env.APP_SECRET_KEY = "test-secret";
});
afterAll(() => {
  if (secret === undefined) delete process.env.APP_SECRET_KEY;
  else process.env.APP_SECRET_KEY = secret;
});

describe("ICS output matches the old feed", () => {
  it("renders the recorded document byte for byte", () => {
    const tasks: FeedTask[] = vectors.actions.map((action) => ({
      id: action.id,
      title: action.title,
      dueDate: action.dueDate,
      dueTime: action.dueTime,
      completed: action.completed,
      job:
        action.jobId === null
          ? null
          : { id: action.jobId, company: action.company ?? "", title: action.jobTitle ?? "" },
    }));
    const body = calendar(tasks, { origin: vectors.origin, host: vectors.host, now: new Date(vectors.now) });
    expect(body).toBe(vectors.body);
    expect(body.split("\r\n").every((line) => Buffer.byteLength(line) <= 75)).toBe(true);
  });

  it("folds at 75 bytes without splitting a character, and escapes like the old text()", () => {
    for (const [line, folded] of Object.entries(vectors.folds)) expect(fold(line)).toBe(folded);
    for (const [value, escaped] of Object.entries(vectors.texts)) expect(icsText(value)).toBe(escaped);
  });

  it("signs feed links like the old app", () => {
    for (const vector of vectors.feedTokens)
      expect(feedToken(vector.userId, vector.version.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-"))).toBe(
        vector.token,
      );
  });
});

describe("the feed", () => {
  const origin = "https://app.example.com";

  async function fetchFeed(token: string) {
    const url = new URL(`${origin}/kalender/${token}.ics`);
    return GET({ params: { token }, url } as never);
  }

  async function status(token: string): Promise<number> {
    try {
      return (await fetchFeed(token)).status;
    } catch (error) {
      return (error as { status: number }).status;
    }
  }

  async function tokenOf(user: { id: number }) {
    const [row] = await db.select({ version: users.calendarFeedVersion }).from(users).where(eq(users.id, user.id));
    return feedToken(user.id, row!.version);
  }

  it("lists the owner's visible dated tasks, privately, in date order", async () => {
    const user = await createUser();
    const other = await createUser();
    const job = await createJob(user, { title: "Developer", company: "Acme", status: "NEW" });
    const applied = await createJob(user, { title: "Analyst", company: "", status: "APPLIED" });
    const foreign = await createJob(other, { title: "Fremd" });
    const [late, first, general, , , , step] = await db
      .insert(jobActions)
      .values([
        { ownerId: user.id, jobId: job.id, title: "Nachfragen, bitte; " + "ä".repeat(80), dueDate: "2028-02-29" },
        { ownerId: user.id, jobId: job.id, title: "Vorstellungsgespräch", dueDate: "2026-11-03", dueTime: "14:30" },
        { ownerId: user.id, title: "Lebenslauf aktualisieren", dueDate: "2026-11-03" },
        { ownerId: user.id, jobId: job.id, title: "Irgendwann" }, // no date: not in a calendar
        { ownerId: user.id, jobId: job.id, title: "Schritt", dueDate: "2026-11-04", suggestionKey: "receipt" }, // NEW
        { ownerId: user.id, jobId: job.id, title: "Weg", dueDate: "2026-11-04", dismissed: true },
        { ownerId: user.id, jobId: applied.id, title: "Prüfen", dueDate: "2026-11-05", suggestionKey: "receipt" },
        { ownerId: other.id, jobId: foreign.id, title: "Private action", dueDate: "2026-11-03" },
      ])
      .returning();

    const response = await fetchFeed(await tokenOf(user));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const body = await response.text();
    expect([...body.matchAll(/^UID:(.*)$/gm)].map((match) => match[1]!.trim())).toEqual([
      `action-${first!.id}@app.example.com`, // same day: the appointment first, untimed tasks after
      `action-${general!.id}@app.example.com`,
      `action-${step!.id}@app.example.com`,
      `action-${late!.id}@app.example.com`,
    ]);
    expect(body).toContain("DTSTART:20261103T143000\r\nDTEND:20261103T153000\r\n");
    expect(body).toContain("DTSTART;VALUE=DATE:20280229");
    expect(body).toContain("Nachfragen\\, bitte\\;");
    expect(body).toContain("SUMMARY:Prüfen (Analyst)\r\n");
    expect(body).toContain(`URL:${origin}/jobs/${job.id}#action-${first!.id}\r\n`);
    expect(body).toContain(
      "SUMMARY:Lebenslauf aktualisieren\r\nDESCRIPTION:Aufgabe\r\nURL:https://app.example.com/\r\n",
    );
    expect(body).not.toContain("Private action");
    expect(body).not.toContain("Irgendwann");
    expect(body).not.toContain("Schritt");
    expect(body).not.toContain("Weg");
    expect(body.split("\r\n").every((line) => Buffer.byteLength(line) <= 75)).toBe(true);
  });

  it("is a 404 for a forged, rotated, legacy or inactive user's link", async () => {
    const user = await createUser();
    const token = await tokenOf(user);
    expect(await status(token)).toBe(200);
    expect(await status(`${user.id}:forged`)).toBe(404);
    expect(await status(token.replace(/^\d+:/, `${user.id + 1}:`))).toBe(404);
    // The pre-version link signed only the user id.
    expect(await status(sign(String(user.id), "calendar-feed"))).toBe(404);

    await db.update(users).set({ calendarFeedVersion: crypto.randomUUID() }).where(eq(users.id, user.id));
    expect(await status(token)).toBe(404);
    const renewed = await tokenOf(user);
    expect(await status(renewed)).toBe(200);
    await db.update(users).set({ isActive: false }).where(eq(users.id, user.id));
    expect(await status(renewed)).toBe(404);
  });

  it("keeps another user's subscription when one is rotated", async () => {
    const user = await createUser();
    const other = await createUser();
    const otherToken = await tokenOf(other);
    await db.update(users).set({ calendarFeedVersion: crypto.randomUUID() }).where(eq(users.id, user.id));
    expect(await status(otherToken)).toBe(200);
  });
});
