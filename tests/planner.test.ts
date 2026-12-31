// The planner:
// suggested steps, tasks, the job
// page's "Als Nächstes", Start's cards and their operations, owner scoping and the two routes. Rules first, pure.
import { randomUUID } from "node:crypto";
import type { Cookies } from "@sveltejs/kit";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  coverLetters,
  jobActions,
  jobs,
  jobSnapshots,
  profiles,
  REMINDERS as DB_REMINDERS,
  searchAgents,
  SUGGESTION_KEYS,
  suggestions,
  TASK_CATEGORIES as DB_CATEGORIES,
} from "../src/lib/server/db/schema/index.ts";
import { NotFoundError, ValidationError } from "../src/lib/server/errors.ts";
import { analyzeJob } from "../src/lib/server/features/jobs/analyze.ts";
import { changeStatus, saveApplicationDate } from "../src/lib/server/features/jobs/header.ts";
import { saveJob } from "../src/lib/server/features/jobs/intake.ts";
import { overview } from "../src/lib/server/features/jobs/overview.ts";
import { berlinToday } from "../src/lib/server/features/jobs/rules.ts";
import { jobPlanner, visibleTasksOf } from "../src/lib/server/features/planner/queries.ts";
import {
  isoWeek,
  nextActions,
  nextItems,
  outlineProgress,
  pickLetter,
  STEPS,
  suggestedSteps,
  weekly,
  weekStart,
  workday,
  type CardJob,
  type Task,
} from "../src/lib/server/features/planner/rules.ts";
import {
  archiveJobs,
  markFollowedUp,
  restoreJobs,
  saveWeeklyGoal,
  startCards,
  tickTasks,
} from "../src/lib/server/features/planner/start.ts";
import {
  createTask,
  deleteTask,
  editTask,
  rescheduleTask,
  setTaskDone,
} from "../src/lib/server/features/planner/tasks.ts";
import { addDays, REMINDERS, TASK_CATEGORIES } from "../src/lib/schemas/planner.ts";
import { actions as startActions, load as startLoad } from "../src/routes/(app)/start/+page.server.ts";
import { actions as taskActions, load as tasksLoad } from "../src/routes/(app)/jobs/[id]/tasks/+page.server.ts";
import { createJob, createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

type User = Awaited<ReturnType<typeof createUser>>;
const TODAY = () => berlinToday();

async function fieldErrors(fn: () => Promise<unknown>): Promise<Record<string, string[]>> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof ValidationError) return error.fields;
    throw error;
  }
  throw new Error("expected a ValidationError");
}

async function insertTask(owner: User, fields: Partial<typeof jobActions.$inferInsert> = {}) {
  const [task] = await db
    .insert(jobActions)
    .values({ ownerId: owner.id, title: "Aufgabe", dueDate: "2026-12-08", ...fields })
    .returning();
  return task!;
}

const stored = async (id: number) => (await db.select().from(jobActions).where(eq(jobActions.id, id)))[0];
const stepsOf = async (jobId: number) =>
  Object.fromEntries(
    (await db.select().from(jobActions).where(eq(jobActions.jobId, jobId)))
      .filter((task) => task.suggestionKey)
      .map((task) => [task.suggestionKey, task]),
  );

describe("planner rules", () => {
  it("repeats the database's value lists", () => {
    expect([...TASK_CATEGORIES]).toEqual([...DB_CATEGORIES]);
    expect([...REMINDERS]).toEqual([...DB_REMINDERS]);
    expect(STEPS.map((step) => step.key)).toEqual([...SUGGESTION_KEYS]);
  });

  it("suggests the steps after an application, weekends moving to Monday", () => {
    expect(workday("2026-09-05")).toBe("2026-09-07"); // Saturday
    expect(workday("2026-09-06")).toBe("2026-09-07"); // Sunday
    expect(workday("2026-09-07")).toBe("2026-09-07");
    const steps = suggestedSteps("2026-09-01", { followUpDays: 14, detailedSteps: true });
    expect(steps.map((step) => [step.key, step.dueDate, step.category])).toEqual([
      ["receipt", "2026-09-02", "general"],
      ["prepare", "2026-09-04", "general"],
      ["followup", "2026-09-15", "followup"],
      ["review", "2026-09-22", "general"],
    ]);
    expect(suggestedSteps("2026-09-04", { followUpDays: 14, detailedSteps: true })[0]?.dueDate).toBe("2026-09-07");
    expect(suggestedSteps("2026-09-01", { followUpDays: 10, detailedSteps: false })).toEqual([
      {
        key: "followup",
        title: "Bei ausbleibender Rückmeldung nachfragen",
        category: "followup",
        dueDate: "2026-09-11",
      },
    ]);
    expect(suggestedSteps("2026-09-01", { followUpDays: 0, detailedSteps: false })).toEqual([]);
    expect(suggestedSteps("2026-09-01", { followUpDays: 0, detailedSteps: true }).map((s) => s.key)).toEqual([
      "receipt",
      "prepare",
      "review",
    ]);
  });

  it("counts the ticked Aufbau parts and picks the letter the card is about", () => {
    expect(outlineProgress(["anrede", "schluss", "unknown"])).toEqual({ done: 2, total: 5 });
    expect(outlineProgress(null)).toEqual({ done: 0, total: 5 });
    const blank = { id: 1, title: "", outline: [], started: false };
    const started = { id: 2, title: "", outline: [], started: true };
    expect(pickLetter([blank, started], null)).toBe(started);
    expect(pickLetter([blank, started], "1")).toBe(blank);
    for (const odd of ["²", "１２", "9".repeat(30), "abc"]) expect(pickLetter([blank, started], odd)).toBe(started);
    expect(pickLetter([], "1")).toBeNull();
  });

  it("decides the card's mode", () => {
    const task = (id: number, fields: Partial<Task> = {}): Task => ({
      id,
      title: `Step ${id}`,
      dueDate: `2026-11-0${id}`,
      dueTime: null,
      completed: false,
      isInterview: false,
      suggestionKey: "",
      modified: false,
      category: "general",
      remind: "none",
      ...fields,
    });
    const tasks = [1, 2, 3, 4, 5].map((id) => task(id));
    const applied = nextActions({ status: "APPLIED", applicationDate: "2026-10-01" }, tasks, null);
    expect([applied.mode, applied.next?.id, applied.later.map((t) => t.id), applied.total]).toEqual([
      "next",
      1,
      [2, 3],
      5,
    ]);
    expect(nextActions({ status: "APPLIED", applicationDate: null }, [], null).mode).toBe("application_date");
    expect(nextActions({ status: "REJECTED", applicationDate: null }, [], null).mode).toBe("idle");
    const letter = { id: 9, title: "", outline: ["anrede"], started: true };
    expect(nextActions({ status: "NEW", applicationDate: null }, [], { ...letter, started: false })).toMatchObject({
      mode: "prepare",
      letter: null,
      documentId: 9,
    });
    expect(nextActions({ status: "NEW", applicationDate: null }, [], letter)).toMatchObject({
      mode: "send",
      letter: { title: "", done: 1, total: 5 },
    });
    expect(nextActions({ status: "NEW", applicationDate: null }, [task(1)], letter).letter).toBeNull();
    expect(nextActions({ status: "NEW", applicationDate: null }, [task(1, { completed: true })], letter).total).toBe(1);
  });

  it("counts ISO weeks from Monday", () => {
    expect(weekStart("2026-12-10")).toBe("2026-12-07");
    expect(weekStart("2026-12-13")).toBe("2026-12-07");
    expect(weekStart("2026-12-07")).toBe("2026-12-07");
    expect(isoWeek("2026-12-10")).toBe(50);
    expect(isoWeek("2027-01-01")).toBe(53);
  });

  const cardJob = (id: number, fields: Partial<CardJob> = {}): CardJob => ({
    id,
    title: `Stelle ${id}`,
    company: `Firma ${id}`,
    status: "NEW",
    archived: false,
    offline: false,
    applicationDate: null,
    fit: null,
    createdAt: new Date(Date.UTC(2026, 10, id)),
    updatedAt: new Date(Date.UTC(2026, 10, id)),
    deadlineDays: null,
    ...fields,
  });

  it("Diese Woche: counts per week against the goal, no averages, and a pick while the goal is open", () => {
    const today = "2026-12-10";
    const monday = "2026-12-07";
    const applied = [monday, addDays(monday, 6), addDays(monday, -1), addDays(monday, -21), addDays(monday, -22)];
    const list = applied.map((date, i) => cardJob(i + 1, { status: "APPLIED", applicationDate: date }));
    list.push(cardJob(10, { status: "APPLIED", applicationDate: monday, archived: true }));
    const week = weekly(list, 3, today);
    expect(week.weeks.map((w) => w.count)).toEqual([0, 1, 1, 0, 1, 3]);
    expect(week.weeks.map((w) => w.current)).toEqual([false, false, false, false, false, true]);
    expect(week.weeks.at(-1)!.week).toBe(50);
    expect(week.weeks[2]!.week).toBe(47);
    expect([week.goal, week.count, week.pick]).toEqual([3, 3, null]);
    expect(JSON.stringify(week)).not.toContain("Ø");
    const open = weekly([...list, cardJob(20, { company: "Bayer", fit: 0.5 }), cardJob(21, { fit: 0.2 })], 5, today);
    expect(open.pick).toEqual({ jobId: 20, company: "Bayer" });
  });

  it("Als Nächstes: tasks due, then the latest draft, then the job to start", () => {
    const today = "2026-12-10";
    const list = [cardJob(1, { company: "Ipsen" }), cardJob(2, { deadlineDays: 9 }), cardJob(3, { fit: 0.9 })];
    const task = (id: number, fields = {}) => ({
      id,
      jobId: 1,
      title: `Task ${id}`,
      dueDate: today,
      suggestionKey: "",
      modified: false,
      completed: false,
      dismissed: false,
      ...fields,
    });
    const items = nextItems(
      list,
      [
        task(1, { dueDate: "2026-12-09" }),
        task(2),
        task(3, { suggestionKey: "receipt" }),
        task(4, { dueDate: "2026-12-11" }),
      ],
      [],
      today,
    );
    expect(items.map((item) => item.key)).toEqual(["task-1", "task-2", "job-2"]);
    const drafted = nextItems(
      list,
      [],
      [
        { id: 5, jobId: 1, kind: "letter", title: "", outline: ["anrede"], updatedAt: new Date(2) },
        { id: 6, jobId: 3, kind: "text", title: "", outline: [], updatedAt: new Date(1) },
      ],
      today,
    );
    expect(drafted.map((item) => item.key)).toEqual(["doc-5", "job-2"]);
    expect(drafted[0]).toMatchObject({ kind: "draft", progress: { done: 1, total: 5 }, company: "Ipsen" });
    // Without a deadline the best fit starts; without a fit the newest saved job.
    expect(nextItems([cardJob(1), cardJob(2, { fit: 0.5 })], [], [], today)[0]?.key).toBe("job-2");
    expect(nextItems([cardJob(1), cardJob(2)], [], [], today)[0]?.key).toBe("job-2");
    // An ad gone offline ends a saved job, not an application: its tasks stay.
    const offline = [cardJob(1, { offline: true, status: "INTERVIEW" }), cardJob(4, { offline: true })];
    expect(nextItems(offline, [task(1), task(2, { jobId: 4 })], [], today).map((item) => item.key)).toEqual(["task-1"]);
  });
});

describe("suggested steps", () => {
  it("start once with the application date, follow it while untouched and keep what the user changed", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    const job = await createJob(user);
    expect(await fieldErrors(() => saveApplicationDate(ctx, job.id, { application_date: "bad" }))).toEqual({
      application_date: ["Bitte ein gültiges Datum eingeben."],
    });
    await saveApplicationDate(ctx, job.id, { application_date: "2026-09-01" });
    const [row] = await db.select().from(jobs).where(eq(jobs.id, job.id));
    expect(row?.status).toBe("APPLIED");
    let steps = await stepsOf(job.id);
    expect(Object.keys(steps).sort()).toEqual(["followup", "prepare", "receipt", "review"]);
    expect(steps.followup?.dueDate).toBe("2026-09-15");
    expect(steps.followup?.category).toBe("followup");
    expect(Object.values(steps).every((step) => step.remind === "none" && step.ownerId === user.id)).toBe(true);

    await editTask(ctx, job.id, { id: steps.followup!.id, title: "Eigene Rückfrage", due_date: "2026-09-20" });
    await setTaskDone(ctx, job.id, { id: steps.receipt!.id, completed: "true" });
    await db.update(jobActions).set({ remindedAt: new Date() }).where(eq(jobActions.id, steps.prepare!.id));
    await saveApplicationDate(ctx, job.id, { application_date: "2026-09-07" });
    steps = await stepsOf(job.id);
    expect([steps.followup?.title, steps.followup?.dueDate, steps.followup?.modified]).toEqual([
      "Eigene Rückfrage",
      "2026-09-20",
      true,
    ]);
    expect([steps.receipt?.completed, steps.receipt?.dueDate]).toEqual([true, "2026-09-02"]);
    expect(steps.prepare?.dueDate).toBe("2026-09-10");
    expect(steps.prepare?.remindedAt).toBeNull(); // a moved date reminds again

    await deleteTask(ctx, job.id, { id: steps.review!.id });
    await saveApplicationDate(ctx, job.id, { application_date: "2026-09-10" });
    steps = await stepsOf(job.id);
    expect(steps.review?.dismissed).toBe(true);
    expect(steps.review?.dueDate).toBe("2026-09-28");
    expect(await db.select().from(jobActions).where(eq(jobActions.jobId, job.id))).toHaveLength(4);
    expect((await jobPlanner(ctx, job.id)).tasks.map((task) => task.id)).not.toContain(steps.review!.id);
  });

  it("a status change starts the plan once; the profile decides which steps", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    const job = await createJob(user);
    await changeStatus(ctx, job.id, { status: "APPLIED" });
    await changeStatus(ctx, job.id, { status: "APPLIED" });
    expect(Object.keys(await stepsOf(job.id))).toHaveLength(4);
    const [row] = await db.select().from(jobs).where(eq(jobs.id, job.id));
    expect(row?.applicationDate).toBe(TODAY());

    await db.insert(profiles).values({ userId: user.id, detailedSteps: false, followUpDays: 21 });
    const other = await createJob(user);
    await saveApplicationDate(ctx, other.id, { application_date: "2026-09-01" });
    const steps = await stepsOf(other.id);
    expect(Object.keys(steps)).toEqual(["followup"]);
    expect(steps.followup?.dueDate).toBe("2026-09-22");
    // Changing the profile does not remove the steps of jobs saved before.
    expect(Object.keys(await stepsOf(job.id))).toHaveLength(4);

    await db.update(profiles).set({ followUpDays: 0 }).where(eq(profiles.userId, user.id));
    const never = await createJob(user);
    await saveApplicationDate(ctx, never.id, { application_date: "2026-09-01" });
    expect(await stepsOf(never.id)).toEqual({});
  });

  it("a parse that fills in the job brings its untouched steps to the profile's choices (old post_save)", async () => {
    const user = await createUser();
    const job = await createJob(user, { title: "", company: "", applicationDate: "2026-09-01" });
    await changeStatus(ctxFor(user), job.id, { status: "APPLIED" });
    const before = await stepsOf(job.id);
    expect(Object.keys(before)).toHaveLength(4);
    expect(before.followup?.dueDate).toBe("2026-09-15");
    await db.insert(profiles).values({ userId: user.id, detailedSteps: false, followUpDays: 21 });
    await db.insert(jobSnapshots).values({ jobId: job.id, source: "paste", pageTitle: "Dev | Acme", rawText: "Dev" });
    expect(await analyzeJob(db, job.id)).toBe(true);
    const [row] = await db.select().from(jobs).where(eq(jobs.id, job.id));
    expect(row).toMatchObject({ title: "Dev", applicationDate: "2026-09-01" });
    const after = await stepsOf(job.id);
    // Steps are never removed; the follow-up moves to the new distance.
    expect(Object.keys(after)).toHaveLength(4);
    expect(after.followup?.dueDate).toBe("2026-09-22");
    expect(after.receipt?.dueDate).toBe(before.receipt?.dueDate);
    // A parse that changes nothing on the job does not save it, so nothing is synced.
    await db.update(profiles).set({ followUpDays: 10 }).where(eq(profiles.userId, user.id));
    await analyzeJob(db, job.id);
    expect((await stepsOf(job.id)).followup?.dueDate).toBe("2026-09-22");
  });

  it("a job saved as already submitted gets its steps; a foreign job is untouched", async () => {
    const user = await createUser();
    const { id } = await saveJob(ctxFor(user), {
      mode: "manual",
      source: "manual",
      title: "Dev",
      company: "Acme",
      status: "APPLIED",
    });
    expect(Object.keys(await stepsOf(id))).toHaveLength(4);
    const stranger = await createUser();
    await expect(changeStatus(ctxFor(stranger), id, { status: "INTERVIEW" })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("interview hides the untouched follow-up step; a rejection hides all untouched ones", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    const job = await createJob(user);
    const own = await insertTask(user, { jobId: job.id, title: "Bewerbung senden", dueDate: "2028-02-29" });
    await changeStatus(ctx, job.id, { status: "APPLIED" });
    const titles = async () => (await jobPlanner(ctx, job.id)).tasks.map((task) => task.title);
    expect(await titles()).toContain("Bei ausbleibender Rückmeldung nachfragen");
    await changeStatus(ctx, job.id, { status: "INTERVIEW" });
    expect(await titles()).not.toContain("Bei ausbleibender Rückmeldung nachfragen");
    expect(await titles()).toContain("Auf mögliche Rückfragen vorbereiten");
    await changeStatus(ctx, job.id, { status: "REJECTED" });
    expect(await titles()).toEqual([own.title]);
  });
});

describe("tasks", () => {
  async function setup() {
    const user = await createUser();
    const job = await createJob(user, { status: "APPLIED", applicationDate: "2026-10-20" });
    return { user, ctx: ctxFor(user), job };
  }

  it("create: always dated, an interview entry moves the job on, a retry saves once", async () => {
    const { user, ctx, job } = await setup();
    const today = TODAY();
    for (const [when, title] of [
      ["1", "Morgen"],
      ["7", "Woche"],
      ["date", "Datum"],
      ["9999", "Weit"],
    ])
      await createTask(ctx, job.id, { title, when, due_date: "2026-12-24" });
    await createTask(ctx, job.id, { title: "Gehalt recherchieren" });
    const rows = await db.select().from(jobActions).where(eq(jobActions.ownerId, user.id));
    const dates = Object.fromEntries(rows.map((row) => [row.title, row.dueDate]));
    expect(dates).toEqual({
      Morgen: addDays(today, 1),
      Woche: addDays(today, 7),
      Datum: "2026-12-24",
      Weit: addDays(today, 365),
      "Gehalt recherchieren": today,
    });
    const plain = rows.find((row) => row.title === "Morgen")!;
    expect([plain.category, plain.remind, plain.isInterview, plain.suggestionKey]).toEqual([
      "general",
      "none",
      false,
      "",
    ]);

    const key = randomUUID();
    const fields = { title: "", due_date: "2026-11-02", due_time: "10:30", is_interview: "true", key };
    const first = await createTask(ctx, job.id, fields);
    const retry = await createTask(ctx, job.id, fields);
    expect([first.replayed, retry.replayed, retry.id]).toEqual([false, true, first.id]);
    const meeting = await stored(first.id);
    expect([meeting?.title, meeting?.category, meeting?.isInterview, meeting?.dueTime]).toEqual([
      "Vorstellungsgespräch",
      "interview",
      true,
      "10:30:00",
    ]);
    const [moved] = await db.select().from(jobs).where(eq(jobs.id, job.id));
    expect([moved?.status, moved?.interviewDate, moved?.updatedAt]).toEqual(["INTERVIEW", today, job.updatedAt]);

    await db.update(jobs).set({ status: "OFFER" }).where(eq(jobs.id, job.id));
    await createTask(ctx, job.id, { title: "Zweites Gespräch", is_interview: true });
    expect((await db.select().from(jobs).where(eq(jobs.id, job.id)))[0]?.status).toBe("OFFER"); // never back
  });

  it("create: validation", async () => {
    const { ctx, job } = await setup();
    expect(await fieldErrors(() => createTask(ctx, job.id, { title: "   " }))).toEqual({
      title: ["Dieses Feld ist zwingend erforderlich."],
    });
    expect(await fieldErrors(() => createTask(ctx, job.id, { title: "x".repeat(201) }))).toEqual({
      title: ["Bitte sicherstellen, dass der Wert aus höchstens 200 Zeichen besteht. (Er besteht aus 201 Zeichen.)"],
    });
    expect(await fieldErrors(() => createTask(ctx, job.id, { title: "x", due_date: "2026-02-30" }))).toEqual({
      due_date: ["Bitte ein gültiges Datum eingeben."],
    });
    expect(await fieldErrors(() => createTask(ctx, job.id, { title: "x", due_time: "25:00" }))).toEqual({
      due_time: ["Bitte eine gültige Uhrzeit eingeben."],
    });
    expect(await fieldErrors(() => createTask(ctx, job.id, { title: { bad: "type" } }))).toEqual({
      title: ["Bitte gültige Textfelder angeben."],
    });
    expect(await fieldErrors(() => createTask(ctx, job.id, { title: "x", category: "party" }))).toHaveProperty(
      "category",
    );
    // Digits in `when` replace a broken date.
    const { id } = await createTask(ctx, job.id, { title: "  Unterlagen\n schicken ", when: "1", due_date: "bad" });
    expect((await stored(id))?.title).toBe("Unterlagen schicken");
  });

  it("edit: fields, Kein Datum, kept choices, undated last, reminders", async () => {
    const { user, ctx, job } = await setup();
    const task = await insertTask(user, { jobId: job.id, title: "Brief", dueDate: "2026-12-08", dueTime: "10:00" });
    const later = await insertTask(user, { jobId: job.id, title: "Later", dueDate: "2027-01-05" });
    await editTask(ctx, job.id, {
      id: task.id,
      title: "Brief",
      due_date: "2026-12-08",
      category: "documents",
      remind: "before",
    });
    expect(await stored(task.id)).toMatchObject({ category: "documents", remind: "before", modified: true });
    await editTask(ctx, job.id, { id: task.id, title: "Renamed", due_date: "2026-12-08", due_time: "10:00" });
    expect(await stored(task.id)).toMatchObject({ title: "Renamed", category: "documents", remind: "before" });
    for (const bad of [{ category: "party" }, { remind: "hourly" }])
      await expect(
        editTask(ctx, job.id, { id: task.id, title: "Brief", due_date: "2026-12-08", ...bad }),
      ).rejects.toBeInstanceOf(ValidationError);

    // A title change does not remind again; a moved date, time or setting does.
    const remindedAt = new Date();
    await db.update(jobActions).set({ remindedAt }).where(eq(jobActions.id, task.id));
    await editTask(ctx, job.id, { id: task.id, title: "Nur umbenannt", due_date: "2026-12-08", due_time: "10:00" });
    expect((await stored(task.id))?.remindedAt).toEqual(remindedAt);
    for (const change of [{ due_date: "2026-12-09" }, { due_time: "14:00" }, { remind: "day" }]) {
      await db.update(jobActions).set({ remindedAt }).where(eq(jobActions.id, task.id));
      const current = (await stored(task.id))!;
      await editTask(ctx, job.id, {
        id: task.id,
        title: current.title,
        due_date: current.dueDate ?? "",
        due_time: current.dueTime ?? "",
        ...change,
      });
      expect((await stored(task.id))?.remindedAt, JSON.stringify(change)).toBeNull();
    }

    await editTask(ctx, job.id, { id: task.id, title: "Brief", due_date: "", due_time: "10:00", remind: "day" });
    expect(await stored(task.id)).toMatchObject({ dueDate: null, dueTime: null, remind: "none" });
    const { tasks } = await jobPlanner(ctx, job.id);
    expect(tasks.map((t) => t.id)).toEqual([later.id, task.id]);
    expect(tasks[1]).toMatchObject({ dueDate: null, dueTime: null });
  });

  it("complete, delete and reschedule", async () => {
    const { user, ctx, job } = await setup();
    const task = await insertTask(user, { jobId: job.id, dueTime: "09:30", suggestionKey: "receipt" });
    for (let i = 0; i < 2; i++) await setTaskDone(ctx, job.id, { id: task.id, completed: true });
    expect((await stored(task.id))?.completed).toBe(true);
    await setTaskDone(ctx, job.id, { id: String(task.id), completed: "false" });
    expect((await stored(task.id))?.completed).toBe(false);
    expect(await fieldErrors(() => setTaskDone(ctx, job.id, { id: task.id }))).toEqual({
      completed: ["Bitte einen Erledigt-Status angeben."],
    });

    await rescheduleTask(ctx, job.id, { id: task.id, due_date: "2026-12-01", title: "Spoofed", due_time: "22:00" });
    expect(await stored(task.id)).toMatchObject({
      title: "Aufgabe",
      dueDate: "2026-12-01",
      dueTime: "09:30:00",
      modified: true,
    });
    for (const value of ["bad", "2026-02-30"])
      expect(await fieldErrors(() => rescheduleTask(ctx, job.id, { id: task.id, due_date: value }))).toEqual({
        due_date: ["Bitte ein gültiges Datum eingeben."],
      });
    expect(await fieldErrors(() => rescheduleTask(ctx, job.id, { id: task.id, due_date: "" }))).toEqual({
      due_date: ["Dieses Feld ist erforderlich."],
    });
    await saveApplicationDate(ctx, job.id, { application_date: "2026-10-01" });
    expect((await stored(task.id))?.dueDate).toBe("2026-12-01"); // a changed step keeps its date

    await deleteTask(ctx, job.id, { id: task.id });
    expect((await stored(task.id))?.dismissed).toBe(true);
    const own = await insertTask(user, { jobId: job.id });
    await deleteTask(ctx, job.id, { id: own.id });
    expect(await stored(own.id)).toBeUndefined();
  });

  it("are owner-scoped: foreign tasks, another job's and general tasks are missing", async () => {
    const { user, ctx, job } = await setup();
    const stranger = await createUser();
    const foreignJob = await createJob(stranger);
    const sibling = await createJob(user);
    const others = [
      await insertTask(stranger, { jobId: foreignJob.id, title: "Private" }),
      await insertTask(user, { jobId: sibling.id }),
      await insertTask(user, { jobId: null }),
    ];
    for (const task of others) {
      for (const run of [
        () => setTaskDone(ctx, job.id, { id: task.id, completed: true }),
        () => rescheduleTask(ctx, job.id, { id: task.id, due_date: "2026-12-01" }),
        () => editTask(ctx, job.id, { id: task.id, title: "x", due_date: "" }),
        () => deleteTask(ctx, job.id, { id: task.id }),
      ])
        await expect(run()).rejects.toBeInstanceOf(NotFoundError);
      expect((await stored(task.id))?.completed).toBe(false);
    }
    await expect(setTaskDone(ctx, job.id, { id: "abc", completed: true })).rejects.toBeInstanceOf(NotFoundError);
    await expect(createTask(ctx, foreignJob.id, { title: "x" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(jobPlanner(ctx, foreignJob.id)).rejects.toBeInstanceOf(NotFoundError);
    expect((await jobPlanner(ctxFor(stranger), foreignJob.id)).tasks.map((t) => t.title)).toEqual(["Private"]);
  });

  it("every visible task of a user, general ones included (calendar, reminders, mails)", async () => {
    const { user, job } = await setup();
    const general = await insertTask(user, { jobId: null, title: "Lebenslauf aktualisieren" });
    await insertTask(user, { jobId: job.id, title: "Weg", suggestionKey: "review", dismissed: true });
    const own = await insertTask(user, { jobId: job.id, title: "Eigene", dueDate: null });
    await insertTask(await createUser(), { title: "Fremd" });
    const list = await visibleTasksOf(db, user.id);
    expect(list.map((task) => task.id)).toEqual([general.id, own.id]);
    expect(list[0]).toMatchObject({ jobId: null, jobTitle: "", jobStatus: null });
    expect(list[1]).toMatchObject({ jobId: job.id, jobTitle: "Stelle", jobStatus: "APPLIED" });
    expect(await visibleTasksOf(db, user.id, eq(jobActions.title, "Eigene"))).toHaveLength(1);
  });
});

describe("Als Nächstes on the job page", () => {
  it("a saved job's card is about a letter: ?doc=, the first started one, whitespace is not started", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    const job = await createJob(user);
    expect((await jobPlanner(ctx, job.id)).next).toMatchObject({ mode: "prepare", documentId: null, letter: null });
    const letter = async (fields: Partial<typeof coverLetters.$inferInsert>) =>
      (
        await db
          .insert(coverLetters)
          .values({ jobId: job.id, ...fields })
          .returning()
      )[0]!;
    await letter({ kind: "text", text: "Freier Text" });
    const blank = await letter({ text: " \n\t" });
    const first = await letter({ text: "Erster Brief", outline: ["anrede"] });
    const second = await letter({
      text: "Zweiter",
      title: "Bewerbung als Data Engineer",
      outline: ["anrede", "schluss"],
    });
    let next = (await jobPlanner(ctx, job.id)).next;
    expect(next).toMatchObject({ mode: "send", documentId: first.id, letter: { title: "", done: 1, total: 5 } });
    next = (await jobPlanner(ctx, job.id, { doc: String(second.id) })).next;
    expect(next).toMatchObject({ documentId: second.id, letter: { title: "Bewerbung als Data Engineer", done: 2 } });
    expect((await jobPlanner(ctx, job.id, { doc: String(blank.id) })).next.mode).toBe("prepare");
    for (const doc of ["²", "１２", "9".repeat(30)])
      expect((await jobPlanner(ctx, job.id, { doc })).next.documentId).toBe(first.id);
    await insertTask(user, { jobId: job.id, title: "Offen" });
    expect((await jobPlanner(ctx, job.id)).next).toMatchObject({
      mode: "send",
      letter: null,
      next: { title: "Offen" },
    });
  });

  it("a submitted job: the next open step with its CTA key, two later ones, the total", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    const job = await createJob(user);
    await changeStatus(ctx, job.id, { status: "APPLIED" });
    const steps = await stepsOf(job.id);
    await setTaskDone(ctx, job.id, { id: steps.receipt!.id, completed: true });
    const { next } = await jobPlanner(ctx, job.id);
    expect(next.mode).toBe("next");
    expect(next.next?.suggestionKey).toBe("prepare");
    expect(next.later.map((t) => t.suggestionKey)).toEqual(["followup", "review"]);
    expect(next.total).toBe(4);
    for (const step of ["prepare", "followup", "review"])
      await setTaskDone(ctx, job.id, { id: steps[step]!.id, completed: true });
    expect((await jobPlanner(ctx, job.id)).next.mode).toBe("idle");
    await db.update(jobs).set({ applicationDate: null }).where(eq(jobs.id, job.id));
    await db.delete(jobActions).where(eq(jobActions.jobId, job.id));
    expect((await jobPlanner(ctx, job.id)).next.mode).toBe("application_date");
  });
});

describe("Start cards", () => {
  async function cards(user: User) {
    const ctx = ctxFor(user);
    return startCards(ctx, await overview(ctx));
  }

  it("Für dich erledigt: the search agents' new finds and the best fit among them (test_feed_new_suggestions_from_agents)", async () => {
    const user = await createUser();
    const other = await createUser();
    await db.insert(profiles).values({ userId: user.id, skills: ["Python", "SQL"] });
    const [agent] = await db.insert(searchAgents).values({ ownerId: user.id, watchId: 1 }).returning();
    const [foreign] = await db.insert(searchAgents).values({ ownerId: other.id, watchId: 2 }).returning();
    let n = 0;
    const make = (owner: User, fields: Partial<typeof suggestions.$inferInsert>) => {
      n += 1;
      return db.insert(suggestions).values({
        ownerId: owner.id,
        jobdataId: `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`,
        url: `https://x.io/${n}`,
        ...fields,
      });
    };
    expect((await cards(user)).feed.suggestions).toEqual({ count: 0, best: null });
    await make(user, {
      title: "Data Analyst",
      company: "Fraunhofer IPA",
      snippet: "Python, SQL und Docker",
      agentId: agent!.id,
    });
    await make(user, { title: "Analyst", company: "Weak", snippet: "Docker und Kubernetes", agentId: agent!.id });
    await make(user, { title: "Own search", company: "Mine", snippet: "Python" }); // the user's own search
    await make(user, {
      title: "Gone",
      company: "Gone",
      snippet: "Python",
      agentId: agent!.id,
      dismissedAt: new Date(),
    });
    await make(other, { title: "Fremd", company: "Fremd", snippet: "Python und SQL", agentId: foreign!.id });
    expect((await cards(user)).feed.suggestions).toEqual({ count: 2, best: { company: "Fraunhofer IPA", fit: 5 } });

    // Nothing named to judge: the count alone ("Von deinen Suchagenten").
    const plain = await createUser();
    const [mine] = await db.insert(searchAgents).values({ ownerId: plain.id, watchId: 3 }).returning();
    await make(plain, { title: "Stelle", company: "Firma", snippet: "Ein nettes Team.", agentId: mine!.id });
    expect((await cards(plain)).feed.suggestions).toEqual({ count: 1, best: null });
  });

  it("Als Nächstes: start, draft, then tasks due today or late first; Auf morgen moves a task out", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    expect((await cards(user)).next).toEqual([]);
    const saved = await createJob(user, { title: "Analyst", company: "Ipsen" });
    expect((await cards(user)).next).toMatchObject([{ kind: "start", jobId: saved.id, company: "Ipsen" }]);
    const applied = await createJob(user, { status: "APPLIED" });
    await db.insert(coverLetters).values({ jobId: applied.id, text: "Schon verschickt" });
    const [doc] = await db
      .insert(coverLetters)
      .values({ jobId: saved.id, text: "Halb fertig", outline: ["anrede", "motivation", "x"] })
      .returning();
    expect((await cards(user)).next).toMatchObject([
      {
        kind: "draft",
        key: `doc-${doc!.id}`,
        documentId: doc!.id,
        documentKind: "letter",
        progress: { done: 2, total: 5 },
      },
    ]);
    const today = TODAY();
    const task = await insertTask(user, { jobId: saved.id, title: "Gehalt recherchieren", dueDate: today });
    await insertTask(user, { jobId: saved.id, title: "Später", dueDate: addDays(today, 1) });
    await insertTask(user, { jobId: saved.id, title: "Vorschlag", suggestionKey: "receipt", dueDate: today });
    const next = (await cards(user)).next;
    expect(next.map((item) => item.kind)).toEqual(["task", "draft"]);
    expect(next[0]).toMatchObject({ taskId: task.id, key: `task-${task.id}`, due: today, company: "Ipsen" });
    await rescheduleTask(ctx, saved.id, { id: task.id, due_date: addDays(today, 1) });
    expect((await cards(user)).next.map((item) => item.kind)).toEqual(["draft"]);
  });

  it("Diese Woche: the goal, saved from Ziel ändern (1 to 20), and the pick", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    expect((await cards(user)).weekly).toMatchObject({ goal: 3, count: 0, pick: null });
    for (const goal of [0, 21, "viele", null, "", "2.5"])
      expect(await fieldErrors(() => saveWeeklyGoal(ctx, { goal }))).toEqual({
        goal: ["Gib ein Wochenziel zwischen 1 und 20 an."],
      });
    expect(await saveWeeklyGoal(ctx, { goal: "5" })).toEqual({ notice: "Wochenziel gespeichert." });
    expect((await db.select().from(profiles).where(eq(profiles.userId, user.id)))[0]?.weeklyGoal).toBe(5);
    const bayer = await createJob(user, { company: "Bayer" });
    expect((await cards(user)).weekly).toMatchObject({ goal: 5, pick: { jobId: bayer.id, company: "Bayer" } });
    await saveWeeklyGoal(ctx, { goal: 4 });
    expect((await cards(user)).weekly.goal).toBe(4);
  });

  it("Für dich erledigt: follow-ups are marked through the job's step, and undone", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    const today = TODAY();
    const oldest = await createJob(user, { status: "APPLIED", applicationDate: addDays(today, -30), company: "UKT" });
    const due = await createJob(user, { status: "APPLIED", applicationDate: addDays(today, -14) });
    await createJob(user, { status: "APPLIED", applicationDate: addDays(today, -13) });
    await createJob(user, { status: "INTERVIEW", applicationDate: addDays(today, -40) });
    const stranger = await createUser();
    const foreign = await createJob(stranger, { status: "APPLIED", applicationDate: addDays(today, -40) });
    const feed = async () => (await cards(user)).feed.followUp;
    expect(await feed()).toEqual([
      { jobId: oldest.id, company: "UKT", title: "Stelle", days: 30 },
      { jobId: due.id, company: "", title: "Stelle", days: 14 },
    ]);
    expect(await markFollowedUp(ctx, { ids: [oldest.id, foreign.id], done: "true" })).toEqual({ count: 1 });
    expect((await feed()).map((item) => item.jobId)).toEqual([due.id]);
    const [step] = await db
      .select()
      .from(jobActions)
      .where(and(eq(jobActions.jobId, oldest.id), eq(jobActions.suggestionKey, "followup")));
    expect([step?.completed, step?.title, step?.dueDate, step?.ownerId]).toEqual([
      true,
      "Bei ausbleibender Rückmeldung nachfragen",
      today,
      user.id,
    ]);
    expect(await db.select().from(jobActions).where(eq(jobActions.jobId, foreign.id))).toEqual([]);
    await markFollowedUp(ctx, { ids: [oldest.id], done: false });
    expect(await feed()).toHaveLength(2);
    expect(await fieldErrors(() => markFollowedUp(ctx, { ids: [foreign.id], done: true }))).toEqual({
      ids: ["Keine Bewerbung ausgewählt."],
    });
    expect(await fieldErrors(() => markFollowedUp(ctx, { ids: [oldest.id] }))).toEqual({
      done: ["Dieses Feld ist erforderlich."],
    });
    expect(await fieldErrors(() => markFollowedUp(ctx, { ids: [], done: true }))).toEqual({
      ids: ["Keine Bewerbung ausgewählt."],
    });
  });

  it("Für dich erledigt: offline ads are archived on confirm, and restored", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    const gone = await createJob(user, { listingUnavailableAt: new Date(Date.now() - 3 * 86_400_000) });
    await createJob(user, { listingUnavailableAt: new Date(), archivedAt: new Date() });
    for (const status of ["APPLIED", "INTERVIEW", "OFFER", "REJECTED"] as const)
      // applied for: never suggested
      await createJob(user, { listingUnavailableAt: new Date(), status });
    await createJob(user);
    const stranger = await createJob(await createUser());
    expect((await cards(user)).feed.offline).toMatchObject([{ jobId: gone.id, days: 3 }]);
    await archiveJobs(ctx, { ids: [gone.id, stranger.id] });
    expect((await cards(user)).feed.offline).toEqual([]);
    const [archived] = await db.select().from(jobs).where(eq(jobs.id, gone.id));
    await archiveJobs(ctx, { ids: [String(gone.id)] }); // a repeat keeps the date
    expect((await db.select().from(jobs).where(eq(jobs.id, gone.id)))[0]?.archivedAt).toEqual(archived?.archivedAt);
    await restoreJobs(ctx, { ids: `${gone.id},${stranger.id}` }); // the cards send one comma-separated field
    expect((await cards(user)).feed.offline).toHaveLength(1);
    expect(await fieldErrors(() => archiveJobs(ctx, { ids: [stranger.id] }))).toEqual({
      ids: ["Keine Bewerbung ausgewählt."],
    });
    expect(await fieldErrors(() => archiveJobs(ctx, { ids: ["not-an-id"] }))).toEqual({
      ids: ["Bitte eine ganze Zahl eingeben."],
    });
    expect(await fieldErrors(() => archiveJobs(ctx, { ids: Array(501).fill(gone.id) }))).toHaveProperty("ids");
  });

  it("Für dich erledigt: old tasks of rejected and archived jobs are ticked off, and reopened", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    const rejected = await createJob(user, { status: "REJECTED", company: "Acme" });
    const own = await insertTask(user, { jobId: rejected.id, title: "Unterlagen nachreichen", dueDate: "2027-01-01" });
    const undated = await insertTask(user, { jobId: rejected.id, title: "Ansprechperson suchen", dueDate: null });
    await insertTask(user, { jobId: rejected.id, title: "Erledigt", completed: true });
    await insertTask(user, { jobId: rejected.id, title: "Nachfragen", suggestionKey: "followup" });
    const withdrawn = await createJob(user, { status: "REJECTED", withdrawn: true, archivedAt: new Date() });
    const mine = await insertTask(user, { jobId: withdrawn.id, title: "Zurückgezogen" });
    const archived = await createJob(user, { archivedAt: new Date(), title: "Archivjob" });
    const adGone = await insertTask(user, { jobId: archived.id, title: "Gehalt recherchieren" });
    await insertTask(user, {
      jobId: (await createJob(user, { status: "APPLIED", listingUnavailableAt: new Date() })).id,
    });
    await insertTask(user, { jobId: (await createJob(user)).id, title: "Aktive Stelle" });
    const stranger = await createUser();
    const foreign = await insertTask(stranger, {
      jobId: (await createJob(stranger, { status: "REJECTED" })).id,
      title: "Fremd",
    });
    const { tasks } = (await cards(user)).feed;
    expect([...tasks.ids].sort((a, b) => a - b)).toEqual([own.id, undated.id, mine.id, adGone.id]);
    expect(Object.fromEntries(tasks.items.map((item) => [item.title, [item.company, item.reason]]))).toEqual({
      "Unterlagen nachreichen": ["Acme", "rejected"],
      "Ansprechperson suchen": ["Acme", "rejected"],
      Zurückgezogen: ["Stelle", "withdrawn"], // company, else the job title
      "Gehalt recherchieren": ["Archivjob", "archived"],
    });
    expect(await tickTasks(ctx, { ids: [...tasks.ids, foreign.id], done: true })).toEqual({ count: 4 });
    expect((await cards(user)).feed.tasks.ids).toEqual([]);
    expect((await stored(foreign.id))?.completed).toBe(false);
    expect(await fieldErrors(() => tickTasks(ctx, { ids: [foreign.id], done: true }))).toEqual({
      ids: ["Keine Aufgabe ausgewählt."],
    });
    await tickTasks(ctx, { ids: [own.id], done: "false" });
    expect((await cards(user)).feed.tasks.ids).toEqual([own.id]);
  });
});

function fakeCookies() {
  const jar = new Map<string, string>();
  return {
    jar,
    cookies: {
      get: (name: string) => jar.get(name),
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      set: (name: string, value: string) => void jar.set(name, value),
      delete: (name: string) => void jar.delete(name),
      serialize: () => "",
    } as unknown as Cookies,
  };
}

/** A form post by `user` to `path`; `enhanced` like the components' fetch (header x-sveltekit-action). */
function post(
  user: User | null,
  path: string,
  fields: Record<string, string | string[]>,
  { enhanced = true, params = {} } = {},
) {
  const url = new URL(`http://app.test${path}`);
  const body = new URLSearchParams();
  for (const [name, value] of Object.entries(fields))
    for (const item of Array.isArray(value) ? value : [value]) body.append(name, item);
  const { jar, cookies } = fakeCookies();
  const headers = enhanced ? { "x-sveltekit-action": "true", accept: "application/json" } : undefined;
  return {
    jar,
    event: {
      request: new Request(url, { method: "POST", body, headers }),
      url,
      params,
      cookies,
      locals: { user: user ? ctxFor(user).user : null, session: null },
      setHeaders: () => {},
    } as never,
  };
}

async function thrown(fn: () => unknown): Promise<unknown> {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected a throw");
}

describe("routes", () => {
  it("/jobs/<id>/tasks runs one command per action; plain posts come back with a toast", async () => {
    const user = await createUser();
    const job = await createJob(user, { status: "APPLIED" });
    const params = { id: String(job.id) };
    const path = `/jobs/${job.id}/tasks`;
    expect(await thrown(() => tasksLoad({ params } as never))).toMatchObject({
      status: 303,
      location: `/jobs/${job.id}#aufgaben`,
    });
    const created = await taskActions.create(
      post(user, `${path}?/create`, { title: "Neu", when: "0", key: randomUUID() }, { params }).event,
    );
    expect(created).toMatchObject({ op: "create", notice: "Gespeichert", replayed: false });
    const id = String((created as { id: number }).id);
    expect(
      await taskActions.edit(post(user, `${path}?/edit`, { id, title: "Neu", due_date: "" }, { params }).event),
    ).toEqual({ op: "edit", notice: "Gespeichert" });
    expect(
      await taskActions.complete(post(user, `${path}?/complete`, { id, completed: "true" }, { params }).event),
    ).toEqual({ op: "complete", notice: "Gespeichert", completed: true });
    expect(await taskActions.step(post(user, `${path}?/step`, { id, completed: "false" }, { params }).event)).toEqual({
      op: "step",
      notice: "Schritt wieder geöffnet",
      completed: false,
    });
    expect(
      await taskActions.reschedule(post(user, `${path}?/reschedule`, { id, due_date: "2027-01-04" }, { params }).event),
    ).toEqual({ op: "reschedule", notice: "Schritt verschoben" });
    expect(await taskActions.create(post(user, `${path}?/create`, { title: " " }, { params }).event)).toMatchObject({
      status: 400,
      data: { errors: { title: ["Dieses Feld ist zwingend erforderlich."] } },
    });

    // Without JavaScript: back to the card (or Start), the message as a toast.
    const plain = post(user, `${path}?/delete`, { id }, { params, enhanced: false });
    expect(await thrown(() => taskActions.delete(plain.event))).toMatchObject({
      status: 303,
      location: `/jobs/${job.id}#aufgaben`,
    });
    expect(JSON.parse(plain.jar.get("flash") ?? "[]")).toEqual([{ text: "Gespeichert", kind: "success" }]);
    const fromStart = post(
      user,
      `${path}?/reschedule&from=start`,
      { id: "1", due_date: "x" },
      { params, enhanced: false },
    );
    expect(await thrown(() => taskActions.reschedule(fromStart.event))).toMatchObject({ status: 303, location: "/" });
    expect(JSON.parse(fromStart.jar.get("flash") ?? "[]")).toEqual([
      { text: "Bitte ein gültiges Datum eingeben.", kind: "error" },
    ]);

    const stranger = await createUser();
    expect(
      await thrown(() => taskActions.create(post(stranger, `${path}?/create`, { title: "x" }, { params }).event)),
    ).toMatchObject({ status: 404 });
    expect(
      await thrown(() =>
        taskActions.create(post(user, "/jobs/x/tasks?/create", { title: "x" }, { params: { id: "x" } }).event),
      ),
    ).toMatchObject({ status: 404 });
    expect(
      await thrown(() => taskActions.create(post(null, `${path}?/create`, { title: "x" }, { params }).event)),
    ).toMatchObject({ status: 303 });
  });

  it("/start runs Start's operations; plain posts come back to Start with a toast", async () => {
    const user = await createUser();
    const job = await createJob(user, { listingUnavailableAt: new Date() });
    expect(await thrown(() => startLoad())).toMatchObject({ status: 303, location: "/" });
    expect(await startActions.weeklyGoal(post(user, "/start?/weeklyGoal", { goal: "7" }).event)).toEqual({
      op: "weeklyGoal",
      notice: "Wochenziel gespeichert.",
    });
    expect(await startActions.archive(post(user, "/start?/archive", { ids: [String(job.id)] }).event)).toEqual({
      op: "archive",
      count: 1,
    });
    expect(await startActions.restore(post(user, "/start?/restore", { ids: String(job.id) }).event)).toEqual({
      op: "restore",
      count: 1,
    });
    expect(
      await startActions.followUp(post(user, "/start?/followUp", { ids: String(job.id), done: "true" }).event),
    ).toEqual({ op: "followUp", count: 1 });
    expect(await startActions.tasks(post(user, "/start?/tasks", { ids: "999", done: "true" }).event)).toMatchObject({
      status: 400,
      data: { errors: { ids: ["Keine Aufgabe ausgewählt."] } },
    });
    const plain = post(user, "/start?/weeklyGoal", { goal: "0" }, { enhanced: false });
    expect(await thrown(() => startActions.weeklyGoal(plain.event))).toMatchObject({ status: 303, location: "/" });
    expect(JSON.parse(plain.jar.get("flash") ?? "[]")).toEqual([
      { text: "Gib ein Wochenziel zwischen 1 und 20 an.", kind: "error" },
    ]);
  });
});
