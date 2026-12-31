// The timed mails: task reminders, the weekly
// review and the daily digest,
// their unsubscribe links and the schedules. Rendering and tokens are compared with vectors recorded from the old
// code (tests/fixtures/mails.json): every mail must match the old one byte for byte.
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { jobActions, profiles } from "../src/lib/server/db/schema/index.ts";
import {
  dailyDigestMail,
  isoWeek,
  sendDailyDigests,
  sendWeeklyReviews,
  weekStart,
  weeklyReviewMail,
  type FollowUp,
} from "../src/lib/server/features/notifications/digests.ts";
import { outbox } from "../src/lib/server/features/notifications/mail.ts";
import { dumps, loads } from "../src/lib/server/features/notifications/signing.ts";
import { dailyDigests, taskReminders, weeklyReviews } from "../src/lib/server/features/notifications/tasks.ts";
import { readUnsubscribeToken, unsubscribeUrl } from "../src/lib/server/features/notifications/unsubscribe.ts";
import { reminderLine, reminderMail, sendTaskReminders } from "../src/lib/server/features/planner/reminders.ts";
import * as dailyRoute from "../src/routes/zusammenfassung/abbestellen/[token]/+server.ts";
import * as weeklyRoute from "../src/routes/wochenrueckblick/abbestellen/[token]/+server.ts";
import { createJob, createUser, db, useCleanDatabase } from "./db.ts";

// A send that fails for these addresses (an SMTP error); everything else reaches the test outbox.
const failFor = vi.hoisted(() => new Set<string>());
vi.mock("../src/lib/server/features/notifications/mail.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/lib/server/features/notifications/mail.ts")>();
  return {
    ...real,
    sendMail: async (mail: { to: string }) => {
      if (failFor.has(mail.to)) throw new Error("smtp down");
      return real.sendMail(mail as never);
    },
  };
});

useCleanDatabase();

interface Recorded {
  to: string[];
  subject: string;
  text: string;
  html: string;
}
interface OldFollowUp {
  company: string;
  title: string;
  days: number;
  page_url: string;
}
const vectors = JSON.parse(readFileSync(new URL("./fixtures/mails.json", import.meta.url), "utf8")) as {
  reminders: {
    case: string;
    now: string;
    name: string;
    to: string;
    tasks: {
      id: number;
      title: string;
      jobId: number | null;
      company: string | null;
      jobTitle: string | null;
      dueDate: string;
      dueTime: string | null;
    }[];
    mail: Recorded;
  }[];
  weekly: {
    case: string;
    profileId: number;
    timestamp: number;
    context: { name: string; applied: number; goal: number; summary: string; saved: number; follow_ups: OldFollowUp[] };
    mail: Recorded;
  }[];
  daily: {
    case: string;
    profileId: number;
    timestamp: number;
    context: { name: string; tasks: { title: string; company: string; url: string }[]; follow_ups: OldFollowUp[] };
    mail: Recorded;
  }[];
  unsubscribe: {
    tokens: { field: string; profileId: number; timestamp: number; token: string; url: string }[];
    invalid: { token: string; loads: unknown }[];
    answers: Record<string, { ok: { status: number; body: string }; bad: { status: number; body: string } }>;
  };
};

const ENV = { APP_SECRET_KEY: "test-secret", APP_SITE_URL: "https://app.example.com" };
let saved: Record<string, string | undefined> = {};
beforeAll(() => {
  saved = Object.fromEntries(Object.keys(ENV).map((name) => [name, process.env[name]]));
  Object.assign(process.env, ENV);
});
afterAll(() => {
  for (const [name, value] of Object.entries(saved))
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
});
beforeEach(() => {
  outbox.length = 0;
  failFor.clear();
});

/** Runs `body` with mail switched off: no SMTP host and not in development. */
async function withoutMail<T>(body: () => Promise<T>): Promise<T> {
  const before = { EMAIL_HOST: process.env.EMAIL_HOST, APP_DEBUG: process.env.APP_DEBUG };
  process.env.EMAIL_HOST = "";
  process.env.APP_DEBUG = "0";
  process.env.APP_SECRET_KEY = "a-long-random-production-secret-0123456789";
  try {
    return await body();
  } finally {
    for (const [name, value] of Object.entries(before))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    process.env.APP_SECRET_KEY = ENV.APP_SECRET_KEY;
  }
}

/** A Berlin wall-clock time in December (UTC+1). */
function berlin(day: string, hour: number, minute = 0): Date {
  return new Date(`${day}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00+01:00`);
}

function followUps(old: OldFollowUp[]): FollowUp[] {
  return old.map((job) => ({
    id: Number(job.page_url.split("/").pop()),
    company: job.company,
    title: job.title,
    days: job.days,
  }));
}

function expectMail(actual: { to: string; subject: string; text: string; html: string }, recorded: Recorded) {
  expect(actual.to).toBe(recorded.to[0]);
  expect(actual.subject).toBe(recorded.subject);
  expect(actual.text).toBe(recorded.text);
  expect(actual.html).toBe(recorded.html);
}

async function profileFor(user: { id: number }, values: Partial<typeof profiles.$inferInsert> = {}) {
  const [row] = await db
    .insert(profiles)
    .values({ userId: user.id, ...values })
    .returning();
  return row!;
}

async function profileRow(id: number) {
  const [row] = await db.select().from(profiles).where(eq(profiles.id, id));
  return row!;
}

describe("rendering matches the old templates", () => {
  it.each(vectors.reminders.map((vector) => [vector.case, vector] as const))("task reminder: %s", (_, vector) => {
    const today = new Date(vector.now).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
    const lines = vector.tasks.map((task) =>
      reminderLine(
        task,
        task.jobId === null ? null : { company: task.company ?? "", title: task.jobTitle ?? "" },
        today,
      ),
    );
    expectMail(reminderMail(vector.to, vector.name, lines), vector.mail);
  });

  it.each(vectors.weekly.map((vector) => [vector.case, vector] as const))("weekly review: %s", (_, vector) => {
    const { context } = vector;
    const mail = weeklyReviewMail("ada@example.org", {
      name: context.name,
      applied: context.applied,
      goal: context.goal,
      summary: context.summary,
      saved: context.saved,
      followUps: followUps(context.follow_ups),
      unsubscribeUrl: unsubscribeUrl(vector.profileId, "weekly", new Date(vector.timestamp * 1000)),
    });
    expectMail(mail, vector.mail);
  });

  it.each(vectors.daily.map((vector) => [vector.case, vector] as const))("daily digest: %s", (_, vector) => {
    const { context } = vector;
    const mail = dailyDigestMail("ada@example.org", {
      name: context.name,
      tasks: context.tasks,
      followUps: followUps(context.follow_ups),
      unsubscribeUrl: unsubscribeUrl(vector.profileId, "daily", new Date(vector.timestamp * 1000)),
    });
    expectMail(mail, vector.mail);
  });
});

describe("unsubscribe tokens", () => {
  const kind = (field: string) => (field === "weekly_email" ? "weekly" : "daily");

  it("signs exactly like the old app and reads every old token", () => {
    for (const vector of vectors.unsubscribe.tokens) {
      const at = new Date(vector.timestamp * 1000);
      expect(unsubscribeUrl(vector.profileId, kind(vector.field), at)).toBe(vector.url);
      expect(readUnsubscribeToken(vector.token, kind(vector.field))).toBe(vector.profileId);
    }
  });

  it("refuses forged, foreign-salted and malformed tokens like the old loads", () => {
    for (const vector of vectors.unsubscribe.invalid) {
      expect(loads(vector.token, "profiles.weekly_unsubscribe") ?? null).toEqual(vector.loads);
      // Only a profile id counts: the old app never signed anything else.
      const expected = typeof vector.loads === "number" ? vector.loads : null;
      expect(readUnsubscribeToken(vector.token, "weekly")).toBe(expected);
    }
  });

  it("round-trips other JSON values, ASCII-escaped", () => {
    const token = dumps({ name: "Müller" }, "salt", new Date(0));
    expect(token.startsWith(`${Buffer.from('{"name":"M\\u00fcller"}').toString("base64url")}:0:`)).toBe(true);
    expect(loads(token, "salt")).toEqual({ name: "Müller" });
    expect(loads(token, "other")).toBeUndefined();
  });
});

describe("unsubscribe links", () => {
  async function get(route: { GET: (event: never) => Promise<Response> }, token: string) {
    const response = await route.GET({ params: { token } } as never);
    return { status: response.status, type: response.headers.get("content-type"), body: await response.text() };
  }

  it("switch off only their own mail of their own profile, without a login", async () => {
    const user = await createUser();
    const other = await createUser();
    const profile = await profileFor(user, { weeklyEmail: true, dailyEmail: true });
    const otherProfile = await profileFor(other, { weeklyEmail: true, dailyEmail: true });
    const weekly = unsubscribeUrl(profile.id, "weekly").split("/").pop()!;
    const daily = unsubscribeUrl(profile.id, "daily").split("/").pop()!;

    expect(await get(dailyRoute, weekly)).toMatchObject({ status: 400, body: "Der Link ist ungültig." });
    expect(await get(weeklyRoute, `${weekly.slice(0, -3)}xyz`)).toMatchObject({ status: 400 });
    const head = await weeklyRoute.HEAD({ params: { token: weekly } } as never);
    expect(head.status).toBe(200);
    expect((await profileRow(profile.id)).weeklyEmail).toBe(true); // HEAD only checks

    expect(await get(weeklyRoute, weekly)).toEqual({
      status: 200,
      type: "text/plain; charset=utf-8",
      body: vectors.unsubscribe.answers.weekly_email!.ok.body,
    });
    expect(await profileRow(profile.id)).toMatchObject({ weeklyEmail: false, dailyEmail: true });
    expect(await get(dailyRoute, daily)).toMatchObject({
      status: 200,
      body: vectors.unsubscribe.answers.daily_email!.ok.body,
    });
    expect(await profileRow(profile.id)).toMatchObject({ weeklyEmail: false, dailyEmail: false });
    expect(await profileRow(otherProfile.id)).toMatchObject({ weeklyEmail: true, dailyEmail: true });
    // A second click answers the same.
    expect((await get(weeklyRoute, weekly)).status).toBe(200);
    expect(vectors.unsubscribe.answers.weekly_email!.bad).toMatchObject({
      status: 400,
      body: "Der Link ist ungültig.",
    });
  });

  it("keep working for links in mails the old app sent", async () => {
    const user = await createUser();
    const profile = await profileFor(user, { weeklyEmail: true }); // id 1, as in the recorded tokens
    const old = vectors.unsubscribe.tokens.find((vector) => vector.field === "weekly_email" && vector.profileId === 1)!;
    expect(profile.id).toBe(1);
    expect((await get(weeklyRoute, old.token)).status).toBe(200);
    expect((await profileRow(profile.id)).weeklyEmail).toBe(false);
  });
});

describe("weekly review", () => {
  const SUNDAY_EVENING = berlin("2026-12-06", 18, 5);
  const SUNDAY_NOON = berlin("2026-12-06", 12);

  async function setUp() {
    const user = await createUser({ email: "ada@example.org", firstName: "Ada" });
    const profile = await profileFor(user, { weeklyEmail: true });
    await createJob(user, {
      company: "Acme & Co",
      title: "Data Analyst",
      status: "APPLIED",
      applicationDate: "2026-11-10",
    });
    await createJob(user, { company: "Beta", title: "Research", status: "APPLIED", applicationDate: "2026-12-02" });
    await profileFor(await createUser({ email: "quiet@example.org" })); // default off
    await profileFor(await createUser({ email: "" }), { weeklyEmail: true }); // wants it, but has no address
    await profileFor(await createUser({ email: "gone@example.org", isActive: false }), { weeklyEmail: true });
    return { user, profile };
  }

  it("goes out once on Sunday evening, then again next week", async () => {
    const { profile } = await setUp();
    expect(await sendWeeklyReviews(db, SUNDAY_NOON)).toBe(0);
    expect(await sendWeeklyReviews(db, new Date(SUNDAY_EVENING.getTime() - 24 * 3600_000))).toBe(0);
    expect(await sendWeeklyReviews(db, SUNDAY_EVENING)).toBe(1);
    expect(await sendWeeklyReviews(db, new Date(SUNDAY_EVENING.getTime() + 2 * 3600_000))).toBe(0);
    expect(outbox).toHaveLength(1);
    const [mail] = outbox;
    expect(mail!.to).toBe("ada@example.org");
    expect(mail!.subject).toBe("Deine Woche bei jobklick.it");
    expect(mail!.text).toContain("1 von 3 Bewerbungen");
    expect(mail!.text).toContain("Acme & Co, Data Analyst"); // not &amp; in the text part
    expect(mail!.text).toContain("noch 2 diese Woche");
    expect(mail!.text).toContain("- 2 neue Stellen gespeichert");
    expect(mail!.html).toContain("Acme &amp; Co");
    expect((await profileRow(profile.id)).weeklyEmailWeek).toBe("2026-W49");
    expect(await sendWeeklyReviews(db, new Date(SUNDAY_EVENING.getTime() + 7 * 24 * 3600_000))).toBe(1);
  });

  it("is sent once when two runs overlap", async () => {
    await setUp();
    const runs = await Promise.all([sendWeeklyReviews(db, SUNDAY_EVENING), sendWeeklyReviews(db, SUNDAY_EVENING)]);
    expect(runs[0]! + runs[1]!).toBe(1);
    expect(outbox).toHaveLength(1);
  });

  it("retries a failed send on the next run without stopping the others", async () => {
    const { profile } = await setUp();
    const bob = await createUser({ email: "bob@example.org" });
    await profileFor(bob, { weeklyEmail: true });
    failFor.add("ada@example.org");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await sendWeeklyReviews(db, SUNDAY_EVENING)).toBe(1);
    expect(warn.mock.calls.flat().join(" ")).not.toContain("ada@example.org"); // no addresses in the logs
    warn.mockRestore();
    expect(outbox.map((mail) => mail.to)).toEqual(["bob@example.org"]);
    expect((await profileRow(profile.id)).weeklyEmailWeek).toBe("");
    failFor.clear();
    expect(await sendWeeklyReviews(db, new Date(SUNDAY_EVENING.getTime() + 60_000))).toBe(1);
  });

  it("sends nothing where mail cannot go out", async () => {
    await setUp();
    expect(await withoutMail(() => sendWeeklyReviews(db, SUNDAY_EVENING))).toBe(0);
    expect(outbox).toEqual([]);
  });

  it("carries a working unsubscribe link", async () => {
    const { profile } = await setUp();
    await sendWeeklyReviews(db, SUNDAY_EVENING);
    const url = outbox[0]!.text.split(/\s+/).find((word) => word.includes("/wochenrueckblick/abbestellen/"))!;
    expect(url.startsWith("https://app.example.com/wochenrueckblick/abbestellen/")).toBe(true);
    const token = url.split("/").pop()!;
    expect((await weeklyRoute.GET({ params: { token: `${token.slice(0, -3)}xyz` } } as never)).status).toBe(400);
    expect((await weeklyRoute.GET({ params: { token } } as never)).status).toBe(200);
    expect((await profileRow(profile.id)).weeklyEmail).toBe(false);
  });

  it("counts weeks like Python's isocalendar", () => {
    expect(isoWeek("2026-12-06")).toBe("2026-W49");
    expect(isoWeek("2026-12-07")).toBe("2026-W50");
    expect(isoWeek("2027-01-01")).toBe("2026-W53");
    expect(isoWeek("2024-12-30")).toBe("2025-W01");
    expect(weekStart("2026-12-06")).toBe("2026-11-30");
  });
});

describe("daily digest", () => {
  const MORNING = berlin("2026-12-07", 8, 5); // a Monday
  const TODAY = "2026-12-07";

  async function setUp() {
    const user = await createUser({ email: "ada@example.org", firstName: "Ada" });
    const profile = await profileFor(user, { dailyEmail: true });
    const job = await createJob(user, {
      company: "Firma 1",
      title: "Analyst",
      status: "APPLIED",
      applicationDate: "2026-11-17",
    });
    await db.insert(jobActions).values({ ownerId: user.id, jobId: job.id, title: "Mappe   schicken", dueDate: TODAY });
    const idle = await createUser({ email: "idle@example.org" });
    const idleProfile = await profileFor(idle, { dailyEmail: true }); // nothing due: no mail
    return { user, profile, job, idleProfile };
  }

  it("goes out once a day from eight, only when something is due", async () => {
    const { idleProfile } = await setUp();
    expect(await sendDailyDigests(db, new Date(MORNING.getTime() - 3600_000))).toBe(0);
    expect(await sendDailyDigests(db, MORNING)).toBe(1);
    expect(await sendDailyDigests(db, new Date(MORNING.getTime() + 3 * 3600_000))).toBe(0);
    expect(outbox).toHaveLength(1);
    const [mail] = outbox;
    expect(mail!.to).toBe("ada@example.org");
    expect(mail!.subject).toBe("Heute bei jobklick.it");
    expect(mail!.text).toContain("Mappe schicken (Firma 1)");
    expect(mail!.text).toContain("Firma 1, Analyst (seit 20 Tagen keine Antwort)");
    expect((await profileRow(idleProfile.id)).dailyEmailDay).toBe(TODAY); // nothing due counts as done
    expect(await sendDailyDigests(db, new Date(MORNING.getTime() + 24 * 3600_000))).toBe(1); // follow-up still due
  });

  it("is sent once when two runs overlap", async () => {
    await setUp();
    const runs = await Promise.all([sendDailyDigests(db, MORNING), sendDailyDigests(db, MORNING)]);
    expect(runs[0]! + runs[1]!).toBe(1);
    expect(outbox).toHaveLength(1);
  });

  it("leaves a failed day open for the next run", async () => {
    const { profile } = await setUp();
    failFor.add("ada@example.org");
    vi.spyOn(console, "warn").mockImplementationOnce(() => {});
    expect(await sendDailyDigests(db, MORNING)).toBe(0);
    expect((await profileRow(profile.id)).dailyEmailDay).toBeNull();
    failFor.clear();
    expect(await sendDailyDigests(db, new Date(MORNING.getTime() + 600_000))).toBe(1);
  });

  it("unsubscribing turns off only the daily mail", async () => {
    const { profile } = await setUp();
    await db.update(profiles).set({ weeklyEmail: true }).where(eq(profiles.id, profile.id));
    await sendDailyDigests(db, MORNING);
    const url = outbox[0]!.text.split(/\s+/).find((word) => word.includes("/zusammenfassung/abbestellen/"))!;
    expect((await dailyRoute.GET({ params: { token: url.split("/").pop()! } } as never)).status).toBe(200);
    expect(await profileRow(profile.id)).toMatchObject({ dailyEmail: false, weeklyEmail: true });
    // A weekly token doesn't work here.
    const weekly = unsubscribeUrl(profile.id, "weekly").split("/").pop()!;
    expect((await dailyRoute.GET({ params: { token: weekly } } as never)).status).toBe(400);
  });
});

describe("task reminders", () => {
  const DAY = "2026-12-08";

  async function setUp() {
    const user = await createUser({ email: "me@example.com", firstName: "Ada" });
    const job = await createJob(user, { company: "Acme" });
    const task = async (values: Partial<typeof jobActions.$inferInsert> = {}) => {
      const [row] = await db
        .insert(jobActions)
        .values({ ownerId: user.id, jobId: job.id, title: "Unterlagen schicken", dueDate: DAY, ...values })
        .returning();
      return row!;
    };
    return { user, job, task };
  }

  async function remindedAt(id: number) {
    const [row] = await db.select({ at: jobActions.remindedAt }).from(jobActions).where(eq(jobActions.id, id));
    return row!.at;
  }

  it("'day' goes out at nine on the due date, once", async () => {
    const { job, task } = await setUp();
    const action = await task({ remind: "day" });
    expect(await sendTaskReminders(db, berlin(DAY, 8, 59))).toBe(0);
    expect(await sendTaskReminders(db, berlin(DAY, 9))).toBe(1);
    expect(outbox).toHaveLength(1);
    const [mail] = outbox;
    expect(mail!.to).toBe("me@example.com");
    expect(mail!.subject).toBe("Erinnerung: Unterlagen schicken");
    expect(mail!.text).toContain(`https://app.example.com/jobs/${job.id}#action-${action.id}`);
    expect(mail!.text).toContain("Acme");
    expect(await remindedAt(action.id)).not.toBeNull();
    expect(await sendTaskReminders(db, berlin(DAY, 12))).toBe(0); // once
    expect(outbox).toHaveLength(1);
  });

  it("'before' goes out the day before, and one mail lists all of a user's tasks", async () => {
    const { task } = await setUp();
    await task({ remind: "before", title: "Erste" });
    await task({ remind: "before", title: "Zweite", jobId: null });
    expect(await sendTaskReminders(db, berlin("2026-12-07", 8))).toBe(0);
    expect(await sendTaskReminders(db, berlin("2026-12-07", 9, 30))).toBe(1);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.text).toContain("Erste");
    expect(outbox[0]!.text).toContain("Zweite, fällig morgen\n  https://app.example.com/\n");
    expect(outbox[0]!.subject).toBe("Erinnerung: 2 Aufgaben stehen an");
  });

  it("skips completed, dismissed, unset, undated and overdue tasks, and everything without mail", async () => {
    const { task } = await setUp();
    await task({ remind: "day", completed: true });
    await task({ remind: "day", dismissed: true, suggestionKey: "review" });
    await task({ remind: "none" });
    await task({ remind: "day", dueDate: null });
    await task({ remind: "day", dueDate: "2026-12-01" }); // overdue: not reminded of any more
    expect(await sendTaskReminders(db, berlin(DAY, 10))).toBe(0);
    await task({ remind: "day", title: "Offen" });
    expect(await withoutMail(() => sendTaskReminders(db, berlin(DAY, 10)))).toBe(0);
    expect(outbox).toEqual([]);
    expect(await sendTaskReminders(db, berlin(DAY, 10))).toBe(1);
  });

  it("skips inactive users and users without an address", async () => {
    const { task } = await setUp();
    const inactive = await createUser({ isActive: false });
    const noAddress = await createUser({ email: "" });
    await db.insert(jobActions).values([
      { ownerId: inactive.id, title: "x", dueDate: DAY, remind: "day" },
      { ownerId: noAddress.id, title: "y", dueDate: DAY, remind: "day" },
    ]);
    await task({ remind: "day" });
    expect(await sendTaskReminders(db, berlin(DAY, 10))).toBe(1);
    expect(outbox.map((mail) => mail.to)).toEqual(["me@example.com"]);
  });

  it("puts a multi-line title on one line in the subject", async () => {
    const { task } = await setUp();
    await task({ remind: "day", title: "Alt\nZeile" }); // stored before the form collapsed it
    expect(await sendTaskReminders(db, berlin(DAY, 9))).toBe(1);
    expect(outbox[0]!.subject).toBe("Erinnerung: Alt Zeile");
  });

  it("retries a failed mail on the next run", async () => {
    const { task } = await setUp();
    const action = await task({ remind: "day" });
    failFor.add("me@example.com");
    vi.spyOn(console, "warn").mockImplementationOnce(() => {});
    expect(await sendTaskReminders(db, berlin(DAY, 10))).toBe(0);
    expect(await remindedAt(action.id)).toBeNull();
    failFor.clear();
    expect(await sendTaskReminders(db, berlin(DAY, 10))).toBe(1);
  });

  it("is sent once when two runs overlap", async () => {
    const { task } = await setUp();
    await task({ remind: "day" });
    await task({ remind: "before", dueDate: "2026-12-09" });
    const runs = await Promise.all([sendTaskReminders(db, berlin(DAY, 9)), sendTaskReminders(db, berlin(DAY, 9))]);
    expect(runs[0]! + runs[1]!).toBe(1);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.subject).toBe("Erinnerung: 2 Aufgaben stehen an");
  });
});

describe("schedules", () => {
  afterEach(() => vi.useRealTimers());

  it("run the old timings in Berlin time", () => {
    expect(weeklyReviews.cron).toBe("*/10 18-23 * * 0");
    expect(dailyDigests.cron).toBe("*/10 8-23 * * *");
    expect(taskReminders.cron).toBe("* * * * *");
    const register = readFileSync(new URL("../src/lib/server/queue/register.ts", import.meta.url), "utf8");
    expect(register).toContain('import "../features/notifications/tasks.ts";');
  });

  it("send what is due when the worker runs them", async () => {
    const user = await createUser({ email: "me@example.com" });
    await db.insert(jobActions).values({ ownerId: user.id, title: "Anrufen", dueDate: "2026-12-08", remind: "day" });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(berlin("2026-12-08", 9, 1));
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    await taskReminders.handler({}, {} as never);
    await taskReminders.handler({}, {} as never);
    expect(info.mock.calls).toEqual([["task reminders sent: 1"]]);
    info.mockRestore();
    expect(outbox).toHaveLength(1);
  });
});
