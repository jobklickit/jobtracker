// The job page's load and its content and contact writes:
// what the page sees, the 404 for someone else's job, the unread marker, the
// sanitised description, the processing state, pasted ad text, fetch retries, and the contact rules and limits.
import { eq } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import * as t from "../src/lib/server/db/schema/index.ts";
import { NotFoundError, ValidationError } from "../src/lib/server/errors.ts";
import { commuteCurrent, routeInputs } from "../src/lib/server/features/jobs/commute.ts";
import {
  CAPTURED,
  captureText,
  NOTHING_TO_RETRY,
  retryFetch,
  RETRYING,
  TOO_MANY_SNAPSHOTS,
} from "../src/lib/server/features/jobs/content.ts";
import { addContact, deleteContact, listContacts, updateContact } from "../src/lib/server/features/jobs/contacts.ts";
import { jobPage, markViewed } from "../src/lib/server/features/jobs/page.ts";
import { sanitizeDescription } from "../src/lib/server/features/jobs/sanitize.ts";
import { stopBoss } from "../src/lib/server/queue/boss.ts";
import { actions, load } from "../src/routes/(app)/jobs/[id]/+page.server.ts";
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

function event(user: User | null, id: string | number, method = "GET", fields: Record<string, string> = {}) {
  const url = new URL(`http://app.test/jobs/${id}`);
  return {
    request: new Request(url, method === "POST" ? { method, body: new URLSearchParams(fields) } : { method }),
    url,
    params: { id: String(id) },
    locals: { user: user ? ctxFor(user).user : null, session: null },
    depends: () => {},
  } as never;
}

const PAST = new Date("2026-01-01T10:00:00Z");

describe("load", () => {
  it("returns the job's page, scoped to its owner", async () => {
    const user = await createUser();
    const job = await createJob(user, {
      title: "Engineer",
      company: "Acme",
      location: "Tübingen",
      url: "https://www.example.org/role",
      status: "APPLIED",
      applicationDate: "2026-10-31",
      tags: ["Favorit"],
      interest: 3,
      createdAt: new Date("2026-10-01T22:30:00Z"),
    });
    const { job: page } = (await load(event(user, job.id))) as { job: Awaited<ReturnType<typeof jobPage>> };
    expect(page).toMatchObject({
      id: job.id,
      title: "Engineer",
      host: "example.org",
      status: "APPLIED",
      closed: false,
      step: 1,
      reached: 1,
      // Saved late on 1 October UTC: 2 October in Berlin.
      progress: [
        { status: "NEW", date: "2026-10-02" },
        { status: "APPLIED", date: "2026-10-31" },
        { status: "INTERVIEW", date: null },
        { status: "OFFER", date: null },
      ],
      tags: ["Favorit"],
      interest: 3,
      place: "Acme, Tübingen",
      processing: false,
      import: null,
      listing: null,
      snapshots: [],
      contacts: [],
      position: null,
    });
  });

  it("answers 404 for another user's job, a missing one and a non-numeric id", async () => {
    const user = await createUser();
    const foreign = await createJob(await createUser());
    await expect(load(event(user, foreign.id))).rejects.toMatchObject({ status: 404 });
    await expect(load(event(user, foreign.id + 1000))).rejects.toMatchObject({ status: 404 });
    await expect(load(event(user, "abc"))).rejects.toMatchObject({ status: 404 });
    await expect(load(event(user, "1e3"))).rejects.toMatchObject({ status: 404 });
    await expect(jobPage(ctxFor(user), foreign.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("sends signed-out visitors to the login", async () => {
    const job = await createJob(await createUser());
    await expect(load(event(null, job.id))).rejects.toMatchObject({ status: 303 });
  });

  it("clears the unread marker on the first view only, without counting as a change", async () => {
    const user = await createUser();
    const job = await createJob(user, { updatedAt: PAST });
    await load(event(user, job.id, "HEAD"));
    expect((await db.select().from(t.jobs))[0]!.viewedAt).toBeNull();
    await load(event(user, job.id));
    const [first] = await db.select().from(t.jobs);
    expect(first!.viewedAt).toBeInstanceOf(Date);
    expect(first!.updatedAt).toEqual(PAST);
    await load(event(user, job.id));
    expect((await db.select().from(t.jobs))[0]!.viewedAt).toEqual(first!.viewedAt);
    // Someone else's view never marks it.
    const other = await createJob(user);
    await markViewed(ctxFor(await createUser()), other.id);
    expect((await db.select().from(t.jobs).where(eq(t.jobs.id, other.id)))[0]!.viewedAt).toBeNull();
  });

  it("offers the user's other tags, most used first, without this job's", async () => {
    const user = await createUser();
    await createJob(user, { tags: ["Remote", "Traumjob"] });
    await createJob(user, { tags: ["remote", "Favorit"] });
    await createJob(await createUser(), { tags: ["Fremd"] });
    const job = await createJob(user, { tags: ["favorit"] });
    // Spelled as on the newest job that has it.
    expect((await jobPage(ctxFor(user), job.id)).knownTags).toEqual(["remote", "Traumjob"]);
  });

  it("brings the listing with a sanitised description, its source and the parser version", async () => {
    const user = await createUser();
    const job = await createJob(user);
    const [snapshot] = await db
      .insert(t.jobSnapshots)
      .values({ jobId: job.id, source: "fetch", sourceUrl: "https://example.org/ad", pageTitle: "Ad", rawText: "x" })
      .returning();
    await db.insert(t.jobSnapshots).values({ jobId: job.id, sourceUrl: "javascript:alert(1)", rawText: "y" });
    await db.insert(t.jobAnalysis).values({
      jobId: job.id,
      snapshotId: snapshot!.id,
      status: "ready",
      inputFingerprint: `v7:${snapshot!.id}`,
      description: '<p onclick="x()">Hi<script>alert(1)</script><img src="https://t.example/p.gif"></p>',
      employmentType: "FULL_TIME, PART_TIME,FULL_TIME",
      salaryMin: "45000.00",
      salaryMax: null,
      salaryCurrency: "EUR",
      remoteType: "hybrid",
    });
    const page = await jobPage(ctxFor(user), job.id);
    expect(page.listing).toMatchObject({
      status: "ready",
      description: "<p>Hi</p>",
      employmentTypes: ["FULL_TIME", "PART_TIME"],
      salaryMin: 45000,
      salaryMax: null,
      remoteType: "hybrid",
      parserVersion: 7,
      source: { title: "Ad", url: "https://example.org/ad" },
    });
    expect(page.snapshots.map((item) => item.url)).toEqual(["", "https://example.org/ad"]);
  });

  it("is processing while the fetch or the parse runs, with the import's state and reason", async () => {
    const user = await createUser();
    const job = await createJob(user);
    await db.insert(t.jobImports).values({ jobId: job.id, state: "pending" });
    expect(await jobPage(ctxFor(user), job.id)).toMatchObject({
      processing: true,
      import: { state: "pending", error: "" },
    });
    await db
      .update(t.jobImports)
      .set({ state: "failed", error: "Die Seite antwortet nicht." })
      .where(eq(t.jobImports.jobId, job.id));
    expect(await jobPage(ctxFor(user), job.id)).toMatchObject({
      processing: false,
      import: { state: "failed", error: "Die Seite antwortet nicht." },
    });
  });

  it("shows the stored travel time only while it was made for today's home and position", async () => {
    const user = await createUser();
    await db.insert(t.profiles).values({
      userId: user.id,
      street: "Hauptstr. 1",
      postalCode: "72070",
      city: "Tübingen",
      country: "Deutschland",
      lat: 48.52,
      lon: 9,
      geocodedFor: "Hauptstr. 1, 72070 Tübingen, Deutschland",
      commuteMode: "transit",
    });
    const job = await createJob(user, {
      company: "Acme",
      location: "Reutlingen",
      lat: 48.49,
      lon: 9.21,
      geocodedFor: "Acme, Reutlingen",
      commuteMinutes: 19,
      // What the old worker stored: Python's json.dumps.
      commuteOrigin: '["Hauptstr. 1, 72070 Tübingen, Deutschland", 48.52, 9.0]',
      commuteDestination: '["Acme, Reutlingen", 48.49, 9.21]',
      commuteCheckedAt: new Date(),
    });
    const page = await jobPage(ctxFor(user), job.id);
    expect(page).toMatchObject({
      position: { lat: 48.49, lon: 9.21 },
      placeLookedUp: true,
      home: { address: "Hauptstr. 1, 72070 Tübingen, Deutschland", city: "Tübingen", lat: 48.52, lon: 9 },
      preferredMode: "transit",
      commute: { minutes: 19, mode: "car", current: true },
    });
    // A moved job (not looked up again yet) or an old estimate is not current.
    const home = { address: page.home.address, lat: 48.52, lon: 9, geocodedFor: page.home.address };
    const row = (await db.select().from(t.jobs))[0]!;
    expect(commuteCurrent({ ...row, location: "Stuttgart" }, home)).toBe(false);
    expect(commuteCurrent({ ...row, commuteCheckedAt: new Date(Date.now() - 31 * 86_400_000) }, home)).toBe(false);
    expect(routeInputs({ ...row, lat: 0.00005 }, home)?.[1]).toBe('["Acme, Reutlingen", 5e-05, 9.21]');
  });
});

describe("sanitising", () => {
  it("keeps harmless markup and drops scripts, styles, images, handlers and unsafe links", () => {
    expect(
      sanitizeDescription(
        '<h2 style="color:red">Rolle</h2><style>p{}</style><a href="javascript:alert(1)">x</a>' +
          '<a href="https://example.org" target="_blank">ok</a><iframe src="https://e.example"></iframe>' +
          '<table><tr><td colspan="2" onclick="x()">t</td></tr></table>',
      ),
    ).toBe(
      '<h2>Rolle</h2><a rel="noopener noreferrer">x</a>' +
        '<a href="https://example.org" rel="noopener noreferrer">ok</a>' +
        '<table><tr><td colspan="2">t</td></tr></table>',
    );
    expect(sanitizeDescription(null)).toBe("");
  });
});

describe("pasted ad text", () => {
  it("is saved as a snapshot, ends the fetch and makes the job processing", async () => {
    const user = await createUser();
    const job = await createJob(user, { title: "Engineer" });
    await db.insert(t.jobImports).values({ jobId: job.id, state: "failed", error: "Anmeldung nötig" });
    const ctx = ctxFor(user);
    expect(await captureText(ctx, job.id, { text: "Wir suchen dich." })).toEqual({ notice: CAPTURED });
    const snapshots = await db.select().from(t.jobSnapshots);
    expect(snapshots).toMatchObject([{ source: "paste", pageTitle: "Engineer", rawText: "Wir suchen dich." }]);
    expect(await jobPage(ctx, job.id)).toMatchObject({
      processing: true,
      import: { state: "complete", error: "" },
    });
    // The same text again is taken without storing it twice.
    expect(await captureText(ctx, job.id, { text: "Wir suchen dich." })).toEqual({ notice: CAPTURED });
    expect(await db.select().from(t.jobSnapshots)).toHaveLength(1);
  });

  it("is refused when blank or past the snapshot limit", async () => {
    const user = await createUser();
    const job = await createJob(user);
    const ctx = ctxFor(user);
    expect(await fieldErrors(() => captureText(ctx, job.id, { text: "  \n" }))).toEqual({
      text: ["Bitte den Anzeigentext einfügen."],
    });
    expect(await fieldErrors(() => captureText(ctx, job.id, {}))).toEqual({
      text: ["Bitte den Anzeigentext einfügen."],
    });
    for (const text of ["eins", "zwei", "drei"]) await captureText(ctx, job.id, { text });
    expect(await fieldErrors(() => captureText(ctx, job.id, { text: "vier" }))).toEqual({
      text: [TOO_MANY_SNAPSHOTS],
    });
    await expect(captureText(ctxFor(await createUser()), job.id, { text: "x" })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("retrying a fetch", () => {
  it("re-queues only a failed one", async () => {
    const user = await createUser();
    const job = await createJob(user);
    const ctx = ctxFor(user);
    expect(await fieldErrors(() => retryFetch(ctx, job.id))).toEqual({ __all__: [NOTHING_TO_RETRY] });
    await db.insert(t.jobImports).values({ jobId: job.id, state: "failed", error: "Offline" });
    expect(await retryFetch(ctx, job.id)).toEqual({ notice: RETRYING });
    expect(await db.select().from(t.jobImports)).toMatchObject([{ state: "pending", error: "" }]);
    // A double click cannot start two.
    expect(await fieldErrors(() => retryFetch(ctx, job.id))).toEqual({ __all__: [NOTHING_TO_RETRY] });
    await expect(retryFetch(ctxFor(await createUser()), job.id)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("contacts", () => {
  const ada = { salutation: "Frau", name: " Ada ", role: "Recruiting", email: "ada@example.org", phone: "+49 (123)" };

  afterEach(() => {
    delete process.env.LIMIT_CONTACTS_PER_JOB;
  });

  it("adds, edits and removes a person", async () => {
    const user = await createUser();
    const job = await createJob(user);
    const ctx = ctxFor(user);
    expect(await addContact(ctx, job.id, ada)).toEqual({ created: true });
    const [saved] = await listContacts(ctx, job.id);
    expect(saved).toMatchObject({ salutation: "Frau", name: "Ada", role: "Recruiting", phone: "+49 (123)" });
    await updateContact(ctx, job.id, saved!.id, { name: "Ada Lovelace", role: "Teamlead" });
    expect(await listContacts(ctx, job.id)).toMatchObject([
      { name: "Ada Lovelace", role: "Teamlead", salutation: "", email: "", phone: "" },
    ]);
    expect((await jobPage(ctx, job.id)).contacts).toMatchObject([{ id: saved!.id, name: "Ada Lovelace" }]);
    await deleteContact(ctx, job.id, saved!.id);
    expect(await listContacts(ctx, job.id)).toEqual([]);
  });

  it("creates nothing for an exact repeat, even at the limit", async () => {
    process.env.LIMIT_CONTACTS_PER_JOB = "2";
    const user = await createUser();
    const job = await createJob(user);
    const ctx = ctxFor(user);
    await addContact(ctx, job.id, ada);
    expect(await addContact(ctx, job.id, ada)).toEqual({ created: false });
    await addContact(ctx, job.id, { name: "Bob" });
    expect(await addContact(ctx, job.id, ada)).toEqual({ created: false });
    expect(await fieldErrors(() => addContact(ctx, job.id, { name: "Carla" }))).toEqual({
      __all__: ["Höchstens 2 Ansprechpersonen. Lösche zuerst ältere."],
    });
    expect(await listContacts(ctx, job.id)).toHaveLength(2);
  });

  it("allows 30 per job by default", async () => {
    const user = await createUser();
    const job = await createJob(user);
    await db
      .insert(t.contacts)
      .values(Array.from({ length: 30 }, (_, index) => ({ jobId: job.id, name: `Person ${index}` })));
    expect(await fieldErrors(() => addContact(ctxFor(user), job.id, { name: "Noch eine" }))).toEqual({
      __all__: ["Höchstens 30 Ansprechpersonen. Lösche zuerst ältere."],
    });
  });

  it("checks name, salutation, e-mail and lengths", async () => {
    const user = await createUser();
    const job = await createJob(user);
    const ctx = ctxFor(user);
    expect(await fieldErrors(() => addContact(ctx, job.id, { name: "  " }))).toEqual({
      name: ["Dieses Feld darf nicht leer sein."],
    });
    expect(await fieldErrors(() => addContact(ctx, job.id, {}))).toEqual({ name: ["Dieses Feld ist erforderlich."] });
    expect(await fieldErrors(() => addContact(ctx, job.id, { name: "A", email: "bad" }))).toEqual({
      email: ["Bitte gültige E-Mail-Adresse eingeben."],
    });
    expect(await fieldErrors(() => addContact(ctx, job.id, { name: "A", salutation: "Divers" }))).toHaveProperty(
      "salutation",
    );
    expect(await fieldErrors(() => addContact(ctx, job.id, { name: "A", phone: "1".repeat(51) }))).toHaveProperty(
      "phone",
    );
  });

  it("treats another user's job or contact as missing", async () => {
    const owner = await createUser();
    const job = await createJob(owner);
    await addContact(ctxFor(owner), job.id, ada);
    const [contact] = await listContacts(ctxFor(owner), job.id);
    const other = ctxFor(await createUser());
    const otherJob = await createJob(
      await db
        .select()
        .from(t.users)
        .then((rows) => rows.at(-1)!),
    );
    await expect(addContact(other, job.id, ada)).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateContact(other, job.id, contact!.id, ada)).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteContact(other, job.id, contact!.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(listContacts(other, job.id)).rejects.toBeInstanceOf(NotFoundError);
    // A contact of one job cannot be edited through another job of the same user.
    await expect(updateContact(other, otherJob.id, contact!.id, ada)).rejects.toBeInstanceOf(NotFoundError);
    expect(await listContacts(ctxFor(owner), job.id)).toHaveLength(1);
  });

  it("are written by the page actions with their notices", async () => {
    const user = await createUser();
    const job = await createJob(user);
    expect(await actions.addContact(event(user, job.id, "POST", { name: "Ada" }))).toEqual({
      op: "addContact",
      notice: "Ansprechperson gespeichert",
    });
    const [contact] = await listContacts(ctxFor(user), job.id);
    expect(
      await actions.updateContact(event(user, job.id, "POST", { contact: String(contact!.id), name: "Ada L." })),
    ).toEqual({ op: "updateContact", notice: "Ansprechperson gespeichert" });
    expect(await actions.deleteContact(event(user, job.id, "POST", { contact: String(contact!.id) }))).toEqual({
      op: "deleteContact",
      notice: "Ansprechperson entfernt",
    });
    await expect(actions.deleteContact(event(user, job.id, "POST", { contact: "x" }))).rejects.toMatchObject({
      status: 404,
    });
    expect(await actions.capture(event(user, job.id, "POST", { text: "" }))).toMatchObject({
      status: 400,
      data: { errors: { text: ["Bitte den Anzeigentext einfügen."] } },
    });
  });
});
