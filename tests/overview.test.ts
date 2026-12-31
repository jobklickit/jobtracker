// Start's list:
// groups, the progress line, the "Nächster Schritt" order, owner scoping and
// the page's query parameters. The rules are pure and tested without the database first.
import { describe, expect, it } from "vitest";
import {
  coverLetters,
  jobActions,
  jobAnalysis,
  jobImports,
  profiles,
  type JobStatus,
} from "../src/lib/server/db/schema/index.ts";
import {
  berlinHour,
  byNextStep,
  daysBetween,
  deadlineOf,
  followUpDue,
  overview,
  rate,
  type JobFacts,
  type OverviewJob,
} from "../src/lib/server/features/jobs/overview.ts";
import { visible } from "../src/lib/server/features/planner/visible.ts";
import { load } from "../src/routes/(app)/+page.server.ts";
import { createJob, createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

const NOW = new Date("2026-12-10T10:00:00Z"); // 11:00 in Berlin
const TODAY = "2026-12-10";
/** The day `n` days from TODAY ("YYYY-MM-DD"). */
const day = (n: number) => new Date(Date.UTC(2026, 11, 10 + n)).toISOString().slice(0, 10);
/** Noon in Berlin, `n` days from TODAY. */
const at = (n: number) => new Date(Date.UTC(2026, 11, 10 + n, 11));

useCleanDatabase();

describe("overview rules", () => {
  const facts = (fields: Partial<JobFacts> = {}): JobFacts => ({
    status: "NEW",
    archived: false,
    offline: false,
    withdrawn: false,
    applicationDate: null,
    createdAt: at(-3),
    hasDraft: false,
    deadline: null,
    overdue: [],
    followUp: false,
    ...fields,
  });

  it("counts whole days between calendar days", () => {
    expect(daysBetween("2026-12-01", "2026-12-10")).toBe(9);
    expect(daysBetween("2026-12-10", "2026-12-01")).toBe(-9);
    expect(daysBetween("2026-03-28", "2026-03-30")).toBe(2); // across the clock change
  });

  it("reads the ad's deadline from the first ten characters of validThrough", () => {
    expect(deadlineOf("2026-12-24")).toBe("2026-12-24");
    expect(deadlineOf("2026-12-24T23:59:59+01:00")).toBe("2026-12-24");
    expect(deadlineOf("20261224")).toBe("2026-12-24");
    for (const bad of [null, "", "bald", "2026-02-30", "24.12.2026", "2026-12"]) expect(deadlineOf(bad)).toBeNull();
  });

  it("groups by the first matching rule", () => {
    const group = (fields: Partial<JobFacts>) => rate(facts(fields), TODAY).group;
    expect(group({ offline: true })).toBe("offline");
    expect(group({ offline: true, status: "REJECTED" })).toBe("done");
    // An application stays in play when its ad goes offline.
    expect(group({ offline: true, status: "APPLIED" })).toBe("wait");
    expect(group({ offline: true, status: "INTERVIEW" })).toBe("now");
    expect(group({ offline: true, status: "OFFER" })).toBe("now");
    expect(group({ status: "REJECTED" })).toBe("done");
    expect(group({ status: "INTERVIEW" })).toBe("now");
    expect(group({ status: "OFFER" })).toBe("now");
    expect(group({ hasDraft: true })).toBe("now");
    expect(group({ deadline: day(14) })).toBe("now");
    expect(group({ deadline: day(15) })).toBe("saved");
    expect(group({ deadline: day(-1) })).toBe("saved");
    expect(group({ status: "APPLIED", hasDraft: true, deadline: day(3) })).toBe("wait"); // drafts and deadlines: NEW only
    expect(group({ status: "APPLIED", overdue: [day(-1)] })).toBe("now");
    expect(group({ status: "APPLIED" })).toBe("wait");
    expect(group({})).toBe("saved");
    expect(group({ archived: true, status: "INTERVIEW" })).toBe("now"); // the list puts every archived job in Archiv
  });

  it("names the most pressing fact first", () => {
    const progress = (fields: Partial<JobFacts>) => rate(facts(fields), TODAY).progress;
    expect(progress({ archived: true, status: "REJECTED", offline: true })).toEqual({ kind: "archived" });
    expect(progress({ status: "REJECTED", offline: true })).toEqual({ kind: "rejected", withdrawn: false });
    expect(progress({ status: "REJECTED", withdrawn: true })).toEqual({ kind: "rejected", withdrawn: true });
    expect(progress({ offline: true, hasDraft: true })).toEqual({ kind: "offline" });
    expect(progress({ offline: true, status: "INTERVIEW" })).toEqual({ kind: "interview" });
    expect(progress({ offline: true, status: "APPLIED", applicationDate: day(-30), followUp: false })).toEqual({
      kind: "applied",
      days: 30,
    });
    expect(progress({ status: "APPLIED", applicationDate: day(-30), followUp: true, overdue: [day(-1)] })).toEqual({
      kind: "followUp",
      days: 30,
    });
    expect(progress({ deadline: TODAY, overdue: [day(-1)] })).toEqual({ kind: "deadline", days: 0 });
    expect(progress({ deadline: day(1) })).toEqual({ kind: "deadline", days: 1 });
    expect(progress({ status: "OFFER", overdue: [day(-2), day(-1)] })).toEqual({ kind: "overdue", count: 2 });
    expect(progress({ status: "OFFER" })).toEqual({ kind: "offer" });
    expect(progress({ status: "INTERVIEW" })).toEqual({ kind: "interview" });
    expect(progress({ status: "APPLIED", applicationDate: day(-5), hasDraft: true })).toEqual({
      kind: "applied",
      days: 5,
    });
    expect(progress({ status: "APPLIED", hasDraft: true })).toEqual({ kind: "draft" }); // applied without a date
    expect(progress({ hasDraft: true })).toEqual({ kind: "draft" });
    expect(progress({ createdAt: at(-1) })).toEqual({ kind: "saved", days: 1 });
    // Saved late in the evening (Berlin), so on the Berlin day before UTC's.
    expect(progress({ createdAt: new Date("2026-12-09T23:30:00Z") })).toEqual({ kind: "saved", days: 0 });
  });

  it("orders by the soonest deadline, overdue task or application date; then the latest change", () => {
    const rated = (id: number, fields: Partial<JobFacts>, updated = at(0)) => ({
      id,
      ...rate(facts(fields), TODAY),
      updatedAt: updated,
    });
    const jobs = [
      rated(1, {}, at(-1)),
      rated(2, {}, at(0)),
      rated(3, { status: "APPLIED", applicationDate: day(-2) }),
      rated(4, { deadline: day(5) }),
      rated(5, { status: "APPLIED", applicationDate: day(-20) }),
      rated(6, { status: "INTERVIEW", overdue: [day(-1), day(-9)] }),
      rated(7, { deadline: day(20), status: "APPLIED", applicationDate: day(-4) }),
    ];
    expect(jobs.sort(byNextStep).map((job) => job.id)).toEqual([5, 6, 7, 3, 4, 2, 1]);
  });

  it("finds a follow-up due after the profile's days, once, while the application waits", () => {
    const job = { status: "APPLIED" as JobStatus, archived: false, applicationDate: day(-14) };
    expect(followUpDue(job, TODAY, 14, false)).toBe(true);
    expect(followUpDue({ ...job, applicationDate: day(-13) }, TODAY, 14, false)).toBe(false);
    expect(followUpDue(job, TODAY, 0, false)).toBe(false); // "Nie"
    expect(followUpDue(job, TODAY, 14, true)).toBe(false); // the followup step is ticked off
    expect(followUpDue({ ...job, archived: true }, TODAY, 14, false)).toBe(false);
    expect(followUpDue({ ...job, status: "INTERVIEW" }, TODAY, 14, false)).toBe(false);
    expect(followUpDue({ ...job, applicationDate: null }, TODAY, 14, false)).toBe(false);
  });

  it("shows own tasks always and suggested steps while they fit the job's status", () => {
    const task = { dismissed: false, completed: false, suggestionKey: "", modified: false };
    expect(visible(task, "NEW")).toBe(true);
    expect(visible(task, null)).toBe(true); // a general task
    expect(visible({ ...task, dismissed: true }, "NEW")).toBe(false);
    const step = { ...task, suggestionKey: "followup" };
    expect(visible(step, "NEW")).toBe(false);
    expect(visible(step, "APPLIED")).toBe(true);
    expect(visible(step, "INTERVIEW")).toBe(false);
    expect(visible({ ...step, suggestionKey: "prepare" }, "INTERVIEW")).toBe(true);
    expect(visible({ ...step, modified: true }, "REJECTED")).toBe(true);
    expect(visible({ ...step, completed: true }, "OFFER")).toBe(true);
    expect(visible({ ...step, modified: true, dismissed: true }, "APPLIED")).toBe(false);
  });

  it("reads the greeting's hour in Berlin", () => {
    expect(berlinHour(new Date("2026-12-10T04:30:00Z"))).toBe(5);
    expect(berlinHour(new Date("2026-07-10T22:30:00Z"))).toBe(0);
  });
});

describe("overview query", () => {
  type Owner = Awaited<ReturnType<typeof createUser>>;
  const listOf = async (owner: Owner) => (await overview(ctxFor(owner), { now: NOW })).jobs;
  const byId = (jobs: OverviewJob[]) => new Map(jobs.map((job) => [job.id, job]));
  const task = (owner: Owner, jobId: number, fields: Partial<typeof jobActions.$inferInsert> = {}) =>
    db.insert(jobActions).values({ ownerId: owner.id, jobId, title: "Anrufen", dueDate: day(-1), ...fields });

  it("returns today, the hour and the user's jobs", async () => {
    const me = await createUser();
    const job = await createJob(me, {
      title: "Engineer",
      company: "Acme",
      location: "Berlin",
      url: "https://www.example.com/jobs/1",
      tags: ["Python"],
      interest: 2,
      fitScore: 0.75,
      createdAt: NOW,
    });
    const page = await overview(ctxFor(me), { now: NOW });
    expect(page.today).toBe(TODAY);
    expect(page.hour).toBe(11);
    expect(page.jobs).toEqual([
      {
        id: job.id,
        title: "Engineer",
        company: "Acme",
        location: "Berlin",
        host: "example.com",
        status: "NEW",
        tags: ["Python"],
        archived: false,
        offline: false,
        processing: false,
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
        applicationDate: null,
        interest: 2,
        fit: 0.75,
        group: "saved",
        progress: { kind: "saved", days: 0 },
      },
    ]);
  });

  it("groups every kind of job (test_groups)", async () => {
    const me = await createUser();
    const interview = await createJob(me, { status: "INTERVIEW" });
    const draft = await createJob(me);
    await db.insert(coverLetters).values({ jobId: draft.id, text: "Sehr geehrte …" });
    const emptyDraft = await createJob(me);
    await db.insert(coverLetters).values({ jobId: emptyDraft.id, text: "" });
    const deadline = await createJob(me);
    await db.insert(jobAnalysis).values({ jobId: deadline.id, validThrough: `${day(10)}T23:59:00+01:00` });
    const far = await createJob(me);
    await db.insert(jobAnalysis).values({ jobId: far.id, validThrough: day(40) });
    const late = await createJob(me);
    await task(me, late.id);
    const applied = await createJob(me, { status: "APPLIED", applicationDate: TODAY });
    const rejected = await createJob(me, { status: "REJECTED" });
    const offline = await createJob(me, { listingUnavailableAt: at(-2) });
    const rejectedOffline = await createJob(me, { status: "REJECTED", listingUnavailableAt: at(-2) });

    const rows = byId(await listOf(me));
    const groups = Object.fromEntries([...rows].map(([id, job]) => [id, job.group]));
    expect(groups).toEqual({
      [interview.id]: "now",
      [draft.id]: "now",
      [emptyDraft.id]: "saved",
      [deadline.id]: "now",
      [far.id]: "saved",
      [late.id]: "now",
      [applied.id]: "wait",
      [rejected.id]: "done",
      [offline.id]: "offline",
      [rejectedOffline.id]: "done",
    });
    expect(rows.get(deadline.id)?.progress).toEqual({ kind: "deadline", days: 10 });
    expect(rows.get(draft.id)?.progress).toEqual({ kind: "draft" });
    expect(rows.get(late.id)?.progress).toEqual({ kind: "overdue", count: 1 });
    expect(rows.get(applied.id)?.progress).toEqual({ kind: "applied", days: 0 });
    expect(rows.get(offline.id)?.progress).toEqual({ kind: "offline" });
    expect(rows.get(rejected.id)?.progress).toEqual({ kind: "rejected", withdrawn: false });
  });

  it("counts only open, visible, own overdue tasks of active jobs", async () => {
    const me = await createUser();
    const job = await createJob(me);
    await task(me, job.id, { dueDate: TODAY }); // due today: not overdue
    await task(me, job.id, { completed: true });
    await task(me, job.id, { dismissed: true });
    await task(me, job.id, { dueDate: null });
    await task(me, job.id, { suggestionKey: "receipt", modified: true }); // visible on a NEW job once edited
    await task(me, job.id, { suggestionKey: "review" }); // untouched suggestion on a NEW job: hidden
    const archived = await createJob(me, { archivedAt: at(-1) });
    await task(me, archived.id);
    await db.insert(jobActions).values({ ownerId: me.id, title: "Allgemein", dueDate: day(-3) }); // no job
    const rows = byId(await listOf(me));
    expect(rows.get(job.id)?.progress).toEqual({ kind: "overdue", count: 1 });
    expect(rows.get(archived.id)?.progress).toEqual({ kind: "archived" });
    expect(rows.get(archived.id)?.group).toBe("saved");
  });

  it("keeps applications with untouched suggested steps waiting (test_untouched_suggestions_…)", async () => {
    const me = await createUser();
    const applied = await createJob(me, { status: "APPLIED", applicationDate: day(-20) });
    await task(me, applied.id, { suggestionKey: "receipt", dueDate: day(-18) });
    await task(me, applied.id, { suggestionKey: "followup", dueDate: day(-6) });
    let row = byId(await listOf(me)).get(applied.id);
    expect(row?.group).toBe("wait");
    expect(row?.progress).toEqual({ kind: "followUp", days: 20 });
    await db.update(jobActions).set({ modified: true });
    row = byId(await listOf(me)).get(applied.id);
    expect(row?.group).toBe("now");
  });

  it("finds due follow-ups by the profile's days (test_follow_up_selection)", async () => {
    const me = await createUser();
    const other = await createUser();
    const oldest = await createJob(me, { status: "APPLIED", applicationDate: day(-30) });
    const due = await createJob(me, { status: "APPLIED", applicationDate: day(-14) });
    const notYet = await createJob(me, { status: "APPLIED", applicationDate: day(-13) });
    const offline = await createJob(me, {
      status: "APPLIED",
      applicationDate: day(-40),
      listingUnavailableAt: at(-1),
    });
    const archived = await createJob(me, { status: "APPLIED", applicationDate: day(-40), archivedAt: at(-1) });
    const interview = await createJob(me, { status: "INTERVIEW", applicationDate: day(-40) });
    await createJob(other, { status: "APPLIED", applicationDate: day(-40) });
    const followUps = async () =>
      (await listOf(me)).filter((job) => job.progress.kind === "followUp").map((job) => job.id);

    expect(await followUps()).toEqual([offline.id, oldest.id, due.id]); // no profile yet: 14 days
    const rows = byId(await listOf(me));
    expect(rows.get(oldest.id)?.progress).toEqual({ kind: "followUp", days: 30 });
    expect(rows.get(notYet.id)?.progress).toEqual({ kind: "applied", days: 13 });
    expect(rows.get(offline.id)?.progress).toEqual({ kind: "followUp", days: 40 }); // the ad may be gone
    expect(rows.get(archived.id)?.progress).toEqual({ kind: "archived" });
    expect(rows.get(interview.id)?.progress).toEqual({ kind: "interview" });

    // Ticking off the job's "Nachfragen" step ends it; another user's ticked step does not.
    await task(me, oldest.id, { suggestionKey: "followup", completed: true });
    await task(other, due.id, { suggestionKey: "followup", completed: true });
    expect(await followUps()).toEqual([offline.id, due.id]);

    await db.insert(profiles).values({ userId: me.id, followUpDays: 13 });
    expect(await followUps()).toEqual([offline.id, due.id, notYet.id]);
    await db.update(profiles).set({ followUpDays: 0 }); // "Nie"
    expect(await followUps()).toEqual([]);
  });

  it("arrives in the Nächster-Schritt order, archived jobs last (test_arrives_in_next_step_order)", async () => {
    const me = await createUser();
    await createJob(me, { company: "Saved", interest: 3 });
    await createJob(me, { company: "Recent", status: "APPLIED", applicationDate: day(-2) });
    await createJob(me, { company: "Old", status: "APPLIED", applicationDate: day(-20), interest: 1 });
    await createJob(me, {
      company: "Archived",
      status: "APPLIED",
      applicationDate: day(-90),
      archivedAt: at(-1),
    });
    const soon = await createJob(me, { company: "Soon" });
    await db.insert(jobAnalysis).values({ jobId: soon.id, validThrough: day(3) });
    const late = await createJob(me, { company: "Late", status: "INTERVIEW" });
    await task(me, late.id, { dueDate: day(-5) });
    expect((await listOf(me)).map((job) => job.company)).toEqual([
      "Old",
      "Late",
      "Recent",
      "Soon",
      "Saved",
      "Archived",
    ]);
  });

  it("breaks ties by the most recent change", async () => {
    const me = await createUser();
    const first = await createJob(me, { company: "Erst", updatedAt: at(-3) });
    const second = await createJob(me, { company: "Dann", updatedAt: at(-1) });
    expect((await listOf(me)).map((job) => job.id)).toEqual([second.id, first.id]);
  });

  it("never shows or counts another user's jobs and tasks (test_isolation)", async () => {
    const me = await createUser();
    const other = await createUser();
    const mine = await createJob(me, { title: "Meine" });
    const foreign = await createJob(other, { title: "Fremde", status: "INTERVIEW" });
    await task(other, foreign.id);
    await db.insert(coverLetters).values({ jobId: foreign.id, text: "Entwurf" });
    // A foreign task pointing at my job (cannot happen through the app) is not mine either.
    await task(other, mine.id);
    const jobs = await listOf(me);
    expect(jobs.map((job) => job.id)).toEqual([mine.id]);
    expect(jobs[0]?.progress.kind).toBe("saved");
    expect((await listOf(other)).map((job) => job.title)).toEqual(["Fremde"]);
  });

  it("flags jobs whose listing is still being processed (test_processing)", async () => {
    const me = await createUser();
    const job = await createJob(me);
    await db.insert(jobImports).values({ jobId: job.id, state: "fetching" });
    expect((await listOf(me))[0]?.processing).toBe(true);
    await db.update(jobImports).set({ state: "complete" });
    expect((await listOf(me))[0]?.processing).toBe(false);
    await db.insert(jobAnalysis).values({ jobId: job.id, status: "pending" });
    expect((await listOf(me))[0]?.processing).toBe(true);
  });

  it("carries archived and offline jobs with their flags", async () => {
    const me = await createUser();
    const active = await createJob(me);
    const archived = await createJob(me, { archivedAt: at(-1) });
    const offline = await createJob(me, { listingUnavailableAt: at(-1) });
    const rows = byId(await listOf(me));
    expect(rows.get(active.id)).toMatchObject({ archived: false, offline: false });
    expect(rows.get(archived.id)).toMatchObject({ archived: true, progress: { kind: "archived" } });
    expect(rows.get(offline.id)).toMatchObject({ offline: true, group: "offline" });
  });
});

describe("Start page load", () => {
  type LoadEvent = Parameters<typeof load>[0];
  const event = (user: Awaited<ReturnType<typeof createUser>> | null, path: string) => {
    const dependencies: string[] = [];
    const url = new URL(`http://localhost${path}`);
    const locals = { user: user && ctxFor(user).user } as App.Locals;
    return {
      event: { url, locals, depends: (key: string) => dependencies.push(key) } as unknown as LoadEvent,
      dependencies,
    };
  };

  it("echoes ?q= and ?offline=1 for the browser and carries every job", async () => {
    const me = await createUser();
    await createJob(me, { title: "Python-Entwicklerin" });
    await createJob(me, { title: "Archiviert", archivedAt: at(-1) });
    const { event: request, dependencies } = event(me, "/?q=%20Python%20&offline=1");
    const data = await (await load(request)).content;
    expect(data.q).toBe("Python");
    expect(data.offline).toBe(true);
    expect(data.jobs).toHaveLength(2); // the search runs in the browser
    expect(dependencies).toEqual(["app:overview"]);
    const plain = await (await load(event(me, "/?offline=0").event)).content;
    expect([plain.q, plain.offline]).toEqual(["", false]);
  });

  it("sends signed-out visitors to the login", async () => {
    await expect(load(event(null, "/?q=x").event)).rejects.toMatchObject({
      status: 303,
      location: "/login?next=%2F%3Fq%3Dx",
    });
  });
});
