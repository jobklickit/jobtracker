// The job page's header writes:
// every action with its date rules and messages, owner scoping, and the page actions around them.
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import * as t from "../src/lib/server/db/schema/index.ts";
import { NotFoundError, ValidationError } from "../src/lib/server/errors.ts";
import {
  acceptOffer,
  archiveJob,
  changeStatus,
  deleteJob,
  mergeTags,
  reopenJob,
  restoreJob,
  saveApplicationDate,
  saveDetails,
  saveTags,
  setInterest,
  withdrawJob,
} from "../src/lib/server/features/jobs/header.ts";
import { berlinToday } from "../src/lib/server/features/jobs/rules.ts";
import { stopBoss } from "../src/lib/server/queue/boss.ts";
import { MESSAGES } from "../src/lib/schemas/fields.ts";
import { JOB_STATUSES, SALUTATIONS, WORK_MODES } from "../src/lib/schemas/job.ts";
import { actions } from "../src/routes/(app)/jobs/[id]/+page.server.ts";
import { createJob, createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();
afterAll(() => stopBoss({ graceful: false }));

type User = Awaited<ReturnType<typeof createUser>>;

async function fieldErrors(fn: () => Promise<unknown>): Promise<Record<string, string[]>> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof ValidationError) return error.fields;
    throw error;
  }
  throw new Error("expected a ValidationError");
}

async function reload(id: number) {
  const [job] = await db.select().from(t.jobs).where(eq(t.jobs.id, id));
  return job!;
}

const PAST = new Date("2026-01-01T10:00:00Z");

describe("schema value lists", () => {
  it("match the database's", () => {
    expect(JOB_STATUSES).toEqual(t.JOB_STATUSES);
    expect(WORK_MODES).toEqual(t.WORK_MODES);
    expect(SALUTATIONS).toEqual(t.SALUTATIONS);
  });
});

describe("status", () => {
  it("stamps the dates of each step and keeps existing ones", async () => {
    const user = await createUser();
    const job = await createJob(user);
    const ctx = ctxFor(user);
    const today = berlinToday();
    expect(await changeStatus(ctx, job.id, { status: "APPLIED" })).toEqual({ notice: "Gespeichert" });
    expect(await reload(job.id)).toMatchObject({ status: "APPLIED", applicationDate: today, interviewDate: null });
    await changeStatus(ctx, job.id, { status: "OFFER" });
    expect(await reload(job.id)).toMatchObject({ status: "OFFER", offerDate: today, interviewDate: null });
    // Back on the rail: dates stay.
    await changeStatus(ctx, job.id, { status: "NEW" });
    expect(await reload(job.id)).toMatchObject({ status: "NEW", applicationDate: today, offerDate: today });
  });

  it("closes with the step it was closed from and the day", async () => {
    const user = await createUser();
    const job = await createJob(user, {
      status: "INTERVIEW",
      applicationDate: "2026-10-01",
      interviewDate: "2026-11-01",
    });
    await changeStatus(ctxFor(user), job.id, { status: "REJECTED" });
    expect(await reload(job.id)).toMatchObject({
      status: "REJECTED",
      closedFrom: "INTERVIEW",
      closedDate: berlinToday(),
      withdrawn: false,
    });
  });

  it("asks for a status and refuses unknown ones", async () => {
    const user = await createUser();
    const job = await createJob(user);
    expect(await fieldErrors(() => changeStatus(ctxFor(user), job.id, {}))).toEqual({
      status: ["Dieses Feld ist erforderlich."],
    });
    expect(await fieldErrors(() => changeStatus(ctxFor(user), job.id, { status: "" }))).toEqual({
      status: ["Dieses Feld ist erforderlich."],
    });
    expect(await fieldErrors(() => changeStatus(ctxFor(user), job.id, { status: "DONE" }))).toEqual({
      status: [MESSAGES.choice],
    });
  });
});

describe("withdraw and reopen", () => {
  it("marks a withdrawal, and Rückgängig returns to the step it was closed from", async () => {
    const user = await createUser();
    const job = await createJob(user, { status: "APPLIED", applicationDate: "2026-10-01" });
    const ctx = ctxFor(user);
    expect(await withdrawJob(ctx, job.id)).toEqual({ notice: "Als zurückgezogen markiert" });
    expect(await reload(job.id)).toMatchObject({
      status: "REJECTED",
      withdrawn: true,
      closedFrom: "APPLIED",
      closedDate: berlinToday(),
    });
    expect(await reopenJob(ctx, job.id)).toEqual({ notice: "Wieder offen" });
    expect(await reload(job.id)).toMatchObject({
      status: "APPLIED",
      withdrawn: false,
      closedFrom: "",
      closedDate: null,
      applicationDate: "2026-10-01",
    });
  });

  it("leaves a closed job alone on withdraw and an open one on reopen", async () => {
    const user = await createUser();
    const closed = await createJob(user, { status: "REJECTED", closedFrom: "APPLIED", updatedAt: PAST });
    await withdrawJob(ctxFor(user), closed.id);
    expect(await reload(closed.id)).toMatchObject({ withdrawn: false, updatedAt: PAST });
    const open = await createJob(user, { status: "INTERVIEW", updatedAt: PAST });
    expect(await reopenJob(ctxFor(user), open.id)).toEqual({ notice: "Wieder offen" });
    expect(await reload(open.id)).toMatchObject({ status: "INTERVIEW", updatedAt: PAST });
  });

  it("reopens a job closed before closed_from existed at its last dated step", async () => {
    const user = await createUser();
    const job = await createJob(user, {
      status: "REJECTED",
      applicationDate: "2026-01-01",
      interviewDate: "2026-02-01",
    });
    await reopenJob(ctxFor(user), job.id);
    expect((await reload(job.id)).status).toBe("INTERVIEW");
  });
});

describe("offer", () => {
  it("is accepted today and can be undone, only while there is an offer", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    const job = await createJob(user, { status: "OFFER", offerDate: "2026-12-01" });
    expect(await acceptOffer(ctx, job.id, true)).toEqual({ notice: "Angebot angenommen" });
    expect((await reload(job.id)).offerAcceptedDate).toBe(berlinToday());
    expect(await acceptOffer(ctx, job.id, false)).toEqual({ notice: "Gespeichert" });
    expect((await reload(job.id)).offerAcceptedDate).toBeNull();

    await acceptOffer(ctx, job.id, true);
    // Leaving OFFER drops the acceptance.
    await changeStatus(ctx, job.id, { status: "INTERVIEW" });
    expect((await reload(job.id)).offerAcceptedDate).toBeNull();
    expect(await fieldErrors(() => acceptOffer(ctx, job.id, true))).toEqual({
      __all__: ["Es liegt kein Angebot vor."],
    });
    expect(await fieldErrors(() => acceptOffer(ctx, job.id, false))).toEqual({
      __all__: ["Es liegt kein Angebot vor."],
    });
  });
});

describe("archive", () => {
  it("archives and restores without touching status or material", async () => {
    const user = await createUser();
    const job = await createJob(user, { status: "APPLIED" });
    const ctx = ctxFor(user);
    expect(await archiveJob(ctx, job.id)).toEqual({ notice: "Bewerbung archiviert" });
    const archived = await reload(job.id);
    expect(archived.archivedAt).toBeInstanceOf(Date);
    expect(archived.status).toBe("APPLIED");
    // Archiving again keeps the first moment.
    await archiveJob(ctx, job.id);
    expect((await reload(job.id)).archivedAt).toEqual(archived.archivedAt);
    expect(await restoreJob(ctx, job.id)).toEqual({ notice: "Bewerbung wiederhergestellt" });
    expect(await reload(job.id)).toMatchObject({ archivedAt: null, status: "APPLIED" });
  });
});

describe("application date", () => {
  it("moves a NEW job to APPLIED and keeps later steps", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    const fresh = await createJob(user);
    expect(await saveApplicationDate(ctx, fresh.id, { application_date: "2026-10-12" })).toEqual({
      notice: "Gespeichert",
    });
    expect(await reload(fresh.id)).toMatchObject({ status: "APPLIED", applicationDate: "2026-10-12" });
    const interview = await createJob(user, { status: "INTERVIEW", applicationDate: "2026-09-01" });
    await saveApplicationDate(ctx, interview.id, { application_date: "2026-09-03" });
    expect(await reload(interview.id)).toMatchObject({ status: "INTERVIEW", applicationDate: "2026-09-03" });
  });

  it("asks for a real date", async () => {
    const user = await createUser();
    const job = await createJob(user);
    const ctx = ctxFor(user);
    expect(await fieldErrors(() => saveApplicationDate(ctx, job.id, {}))).toEqual({
      application_date: ["Dieses Feld ist erforderlich."],
    });
    expect(await fieldErrors(() => saveApplicationDate(ctx, job.id, { application_date: "2026-02-30" }))).toEqual({
      application_date: ["Bitte ein gültiges Datum eingeben."],
    });
    expect(await fieldErrors(() => saveApplicationDate(ctx, job.id, { application_date: "12.10.2026" }))).toEqual({
      application_date: ["Bitte ein gültiges Datum eingeben."],
    });
  });
});

describe("details", () => {
  it("saves the fields given and keeps the others", async () => {
    const user = await createUser();
    const job = await createJob(user, { title: "Alt", company: "Acme", location: "Berlin" });
    const ctx = ctxFor(user);
    expect(await saveDetails(ctx, job.id, { title: "  Neu  ", work_mode: "hybrid" })).toEqual({
      notice: "Gespeichert",
    });
    expect(await reload(job.id)).toMatchObject({
      title: "Neu",
      company: "Acme",
      location: "Berlin",
      workMode: "hybrid",
      status: "NEW",
    });
    // An empty date is not sent by the sheet and clears nothing.
    await saveDetails(ctx, job.id, { company: "", application_date: "" });
    expect(await reload(job.id)).toMatchObject({ company: "", applicationDate: null, status: "NEW" });
    await saveDetails(ctx, job.id, { application_date: "2026-10-31" });
    expect(await reload(job.id)).toMatchObject({ applicationDate: "2026-10-31", status: "APPLIED" });
  });

  it("changes the link through intake: new canonical URL, duplicates refused, nothing else saved then", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    await createJob(user, { url: "https://example.org/taken", canonicalUrl: "https://example.org/taken" });
    const job = await createJob(user, {
      title: "Stelle",
      url: "https://example.org/a",
      canonicalUrl: "https://example.org/a",
    });
    await saveDetails(ctx, job.id, { url: "https://Example.org/b/?utm_source=x" });
    expect(await reload(job.id)).toMatchObject({
      url: "https://Example.org/b/?utm_source=x",
      canonicalUrl: "https://example.org/b",
    });
    expect(
      await fieldErrors(() =>
        saveDetails(ctx, job.id, { title: "Nicht gespeichert", url: "https://example.org/taken/" }),
      ),
    ).toEqual({ url: ["Dieser Link gehört bereits zu einer anderen gespeicherten Bewerbung."] });
    expect((await reload(job.id)).title).toBe("Stelle");
  });

  it("checks link scheme and lengths", async () => {
    const user = await createUser();
    const job = await createJob(user);
    const ctx = ctxFor(user);
    expect(await fieldErrors(() => saveDetails(ctx, job.id, { url: "ftp://example.org/x" }))).toEqual({
      url: [MESSAGES.url],
    });
    expect(await fieldErrors(() => saveDetails(ctx, job.id, { title: "x".repeat(501) }))).toEqual({
      title: [MESSAGES.maxLength(500, 501)],
    });
    expect(await fieldErrors(() => saveDetails(ctx, job.id, { work_mode: "office" }))).toEqual({
      work_mode: [MESSAGES.choice],
    });
  });
});

describe("tags", () => {
  it("adds, ignores repeats in any spelling, removes ignoring case", async () => {
    const user = await createUser();
    const job = await createJob(user, { tags: ["Favorit"] });
    const ctx = ctxFor(user);
    await saveTags(ctx, job.id, { add_tag: " Remote " });
    expect((await reload(job.id)).tags).toEqual(["Favorit", "Remote"]);
    await saveTags(ctx, job.id, { add_tag: "favorit" });
    expect((await reload(job.id)).tags).toEqual(["Favorit", "Remote"]);
    await saveTags(ctx, job.id, { remove_tag: "REMOTE" });
    expect((await reload(job.id)).tags).toEqual(["Favorit"]);
    await saveTags(ctx, job.id, { tags: "a, b,,  c, A" });
    expect((await reload(job.id)).tags).toEqual(["a", "b", "c"]);
  });

  it("allows at most 10 tags of at most 40 characters", async () => {
    const user = await createUser();
    const ten = Array.from({ length: 10 }, (_, index) => `t${index}`);
    const job = await createJob(user, { tags: ten });
    const ctx = ctxFor(user);
    expect(await fieldErrors(() => saveTags(ctx, job.id, { add_tag: "elf" }))).toEqual({
      tags: ["Maximal 10 Tags mit jeweils 40 Zeichen."],
    });
    expect(() => mergeTags([], { tags: "x".repeat(41) })).toThrow("Maximal 10 Tags mit jeweils 40 Zeichen.");
    expect((await reload(job.id)).tags).toEqual(ten);
  });
});

describe("interest", () => {
  it("sets and clears the heart without counting as a change of the application", async () => {
    const user = await createUser();
    const job = await createJob(user, { updatedAt: PAST });
    const ctx = ctxFor(user);
    expect(await setInterest(ctx, job.id, { interest: "3" })).toEqual({ interest: 3 });
    expect(await reload(job.id)).toMatchObject({ interest: 3, updatedAt: PAST });
    await setInterest(ctx, job.id, { interest: "" });
    expect((await reload(job.id)).interest).toBeNull();
    expect(await fieldErrors(() => setInterest(ctx, job.id, { interest: "4" }))).toEqual({
      interest: ["Wähle 1 bis 3 Sterne."],
    });
  });
});

describe("delete", () => {
  it("removes the job with what belongs to it", async () => {
    const user = await createUser();
    const job = await createJob(user);
    await db.insert(t.contacts).values({ jobId: job.id, name: "Ada" });
    await deleteJob(ctxFor(user), job.id);
    expect(await db.select().from(t.jobs)).toEqual([]);
    expect(await db.select().from(t.contacts)).toEqual([]);
  });
});

describe("owner scoping", () => {
  it("treats another user's job like a missing one, and changes nothing", async () => {
    const owner = await createUser();
    const other = ctxFor(await createUser());
    const job = await createJob(owner, { updatedAt: PAST });
    const writes: (() => Promise<unknown>)[] = [
      () => changeStatus(other, job.id, { status: "APPLIED" }),
      () => withdrawJob(other, job.id),
      () => reopenJob(other, job.id),
      () => acceptOffer(other, job.id, true),
      () => archiveJob(other, job.id),
      () => restoreJob(other, job.id),
      () => saveApplicationDate(other, job.id, { application_date: "2026-10-01" }),
      () => saveDetails(other, job.id, { title: "x", url: "https://example.org/x" }),
      () => saveTags(other, job.id, { add_tag: "x" }),
      () => setInterest(other, job.id, { interest: "3" }),
      () => deleteJob(other, job.id),
      () => changeStatus(other, job.id + 1000, { status: "APPLIED" }),
    ];
    for (const write of writes) await expect(write()).rejects.toBeInstanceOf(NotFoundError);
    expect(await reload(job.id)).toMatchObject({ status: "NEW", title: "Stelle", updatedAt: PAST, archivedAt: null });
  });
});

describe("page actions", () => {
  function post(user: User | null, id: string | number, fields: Record<string, string> = {}) {
    const url = new URL(`http://app.test/jobs/${id}`);
    return {
      request: new Request(url, { method: "POST", body: new URLSearchParams(fields) }),
      url,
      params: { id: String(id) },
      locals: { user: user ? ctxFor(user).user : null, session: null },
    } as never;
  }

  it("answer the operation and its notice", async () => {
    const user = await createUser();
    const job = await createJob(user, { status: "OFFER" });
    expect(await actions.status(post(user, job.id, { status: "OFFER" }))).toEqual({
      op: "status",
      notice: "Gespeichert",
    });
    expect(await actions.acceptOffer(post(user, job.id))).toEqual({ op: "acceptOffer", notice: "Angebot angenommen" });
    expect(await actions.withdraw(post(user, job.id))).toEqual({
      op: "withdraw",
      notice: "Als zurückgezogen markiert",
    });
    expect(await actions.reopen(post(user, job.id))).toEqual({ op: "reopen", notice: "Wieder offen" });
    expect(await actions.archive(post(user, job.id))).toEqual({ op: "archive", notice: "Bewerbung archiviert" });
    expect(await actions.restore(post(user, job.id))).toEqual({
      op: "restore",
      notice: "Bewerbung wiederhergestellt",
    });
    expect(await actions.interest(post(user, job.id, { interest: "3" }))).toEqual({ op: "interest", notice: "" });
    expect(await actions.tags(post(user, job.id, { add_tag: "Neu" }))).toEqual({ op: "tags", notice: "Gespeichert" });
  });

  it("turn validation errors into the form format", async () => {
    const user = await createUser();
    const job = await createJob(user);
    const result = await actions.applicationDate(post(user, job.id, { application_date: "" }));
    expect(result).toMatchObject({
      status: 400,
      data: { errors: { application_date: ["Dieses Feld ist erforderlich."] }, values: { application_date: "" } },
    });
  });

  it("answer 404 for a bad id or another user's job", async () => {
    const user = await createUser();
    const job = await createJob(await createUser());
    await expect(actions.archive(post(user, "abc"))).rejects.toMatchObject({ status: 404 });
    await expect(actions.archive(post(user, job.id))).rejects.toMatchObject({ status: 404 });
    await expect(actions.delete(post(user, job.id))).rejects.toMatchObject({ status: 404 });
  });

  it("send signed-out visitors to the login", async () => {
    const job = await createJob(await createUser());
    await expect(actions.archive(post(null, job.id))).rejects.toMatchObject({ status: 303 });
  });

  it("go to the start page after deleting", async () => {
    const user = await createUser();
    const job = await createJob(user);
    await expect(actions.delete(post(user, job.id))).rejects.toMatchObject({ status: 303, location: "/" });
    expect(await db.select().from(t.jobs)).toEqual([]);
  });
});
