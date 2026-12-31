// The operations an AI assistant calls over MCP (features/api/tools.ts), without the JSON-RPC around them.
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { jobAnalysis, jobImports, jobs, jobSnapshots, notes, suggestions } from "../src/lib/server/db/schema/index.ts";
import {
  addJobNote,
  fetchJob,
  saveJobForAssistant,
  searchJobs,
  setJobStatus,
  ToolError,
} from "../src/lib/server/features/api/tools.ts";
import { berlinToday } from "../src/lib/server/features/jobs/rules.ts";
import { stopBoss } from "../src/lib/server/queue/boss.ts";
import { createJob, createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

afterAll(async () => {
  await stopBoss({ graceful: false });
});

let me: Awaited<ReturnType<typeof createUser>>;
let job: Awaited<ReturnType<typeof createJob>>;
let theirs: Awaited<ReturnType<typeof createJob>>;

beforeEach(async () => {
  me = await createUser({ firstName: "Ada" });
  job = await createJob(me, {
    url: "https://x.io/a",
    canonicalUrl: "https://x.io/a",
    title: "Data Analyst",
    company: "Acme",
    location: "Tübingen",
  });
  const other = await createUser();
  theirs = await createJob(other, {
    url: "https://x.io/b",
    canonicalUrl: "https://x.io/b",
    title: "Secret",
    company: "Other GmbH",
  });
});

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => (error instanceof ToolError ? error.message : Promise.reject(error)),
  );

describe("search and fetch", () => {
  it("find only the user's own jobs", async () => {
    const ctx = ctxFor(me);
    const found = await searchJobs(ctx, { query: "analyst tübingen" });
    expect(found.results.map((r) => r.id)).toEqual([String(job.id)]);
    expect(found.results[0]!.url).toMatch(new RegExp(`/jobs/${job.id}$`));
    expect(found.results[0]!.title).toBe("Data Analyst – Acme (Hinzugefügt)");
    expect(JSON.stringify(await searchJobs(ctx, {}))).not.toContain("Other GmbH");
    const fetched = await fetchJob(ctx, job.id); // a number is fine too
    expect(fetched.text).toContain("Firma: Acme");
    expect(fetched.metadata.status).toBe("NEW");
    expect(await failure(fetchJob(ctx, String(theirs.id)))).toBe(`Keine Bewerbung mit der ID ${theirs.id}.`);
    expect(await failure(fetchJob(ctx, "abc"))).toBe("Keine Bewerbung mit der ID abc.");
  });

  it("say what changed and how long the ad is valid", async () => {
    const ctx = ctxFor(me);
    const found = await searchJobs(ctx, {});
    expect(found.total).toBe(1);
    expect(found.results[0]).toMatchObject({ status: "NEW", company: "Acme", listing_unavailable: false });
    const today = berlinToday();
    expect((await searchJobs(ctx, { since: today })).total).toBe(1);
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    expect((await searchJobs(ctx, { since: tomorrow })).results).toEqual([]);
    expect(await failure(searchJobs(ctx, { since: "gestern" }))).toBe("since muss ein Datum sein (JJJJ-MM-TT).");

    const [snapshot] = await db
      .insert(jobSnapshots)
      .values({ jobId: job.id, rawText: "x", sourceUrl: job.url, source: "extension" })
      .returning();
    await db
      .insert(jobAnalysis)
      .values({
        jobId: job.id,
        status: "ready",
        inputFingerprint: `v1:${snapshot!.id}`,
        validThrough: "2020-11-15T23:59",
      })
      .onConflictDoUpdate({
        target: jobAnalysis.jobId,
        set: { status: "ready", inputFingerprint: `v1:${snapshot!.id}`, validThrough: "2020-11-15T23:59" },
      });
    await db.update(jobs).set({ listingUnavailableAt: new Date() }).where(eq(jobs.id, job.id));
    const fetched = await fetchJob(ctx, job.id);
    expect(fetched.text).toContain("Anzeige gültig bis: 2020-11-15 (abgelaufen)");
    expect(fetched.text).toContain("nicht mehr online");
    expect(fetched.metadata).toMatchObject({ valid_through: "2020-11-15", listing_unavailable: true });
  });
});

describe("writes", () => {
  it("save, set the status and add a note, only on the user's own jobs", async () => {
    const ctx = ctxFor(me);
    await db.insert(suggestions).values({
      ownerId: me.id,
      jobdataId: "00000000-0000-4000-8000-000000000001",
      url: "https://y.io/jobs/1",
      title: "Hit",
    });
    const saved = await saveJobForAssistant(ctx, { url: "https://y.io/jobs/1" });
    expect(saved).toMatchObject({ created: true, message: "Gespeichert.", similar: [] });
    const [task] = await db
      .select()
      .from(jobImports)
      .where(eq(jobImports.jobId, Number(saved.id)));
    expect(task!.state).toBe("pending"); // the worker loads it
    expect(await db.$count(suggestions)).toBe(0); // no longer waits in "Jobs auswählen"
    const again = await saveJobForAssistant(ctx, { url: "https://y.io/jobs/1" });
    expect(again).toMatchObject({ created: false, message: "Diese Stelle war schon gespeichert." });
    const manual = await saveJobForAssistant(ctx, { title: "Werkstudent", company: "Bosch" });
    const [row] = await db
      .select()
      .from(jobs)
      .where(eq(jobs.id, Number(manual.id)));
    expect(row!.company).toBe("Bosch");
    expect(await failure(saveJobForAssistant(ctx, {}))).toBe(
      "Gib einen Link, den Anzeigentext oder Stelle und Firma an.",
    );

    expect(await setJobStatus(ctx, String(job.id), "OFFER")).toEqual({
      id: String(job.id),
      status: "OFFER",
      label: "Angebot",
    });
    expect(await failure(setJobStatus(ctx, job.id, "HIRED"))).toBe(
      "Unbekannter Status. Erlaubt: NEW (Hinzugefügt), APPLIED (Beworben), INTERVIEW (Gespräch), OFFER (Angebot), " +
        "REJECTED (Absage)",
    );
    expect(await failure(setJobStatus(ctx, theirs.id, "OFFER"))).toBe(`Keine Bewerbung mit der ID ${theirs.id}.`);

    expect(await addJobNote(ctx, String(job.id), " Gespräch am Montag ")).toEqual({
      id: String(job.id),
      message: "Notiz gespeichert.",
    });
    expect(await failure(addJobNote(ctx, job.id, "  "))).toBe("Die Notiz ist leer.");
    expect(await failure(addJobNote(ctx, theirs.id, "x"))).toBe(`Keine Bewerbung mit der ID ${theirs.id}.`);
    const [mine] = await db.select().from(jobs).where(eq(jobs.id, job.id));
    const [other] = await db.select().from(jobs).where(eq(jobs.id, theirs.id));
    expect([mine!.status, mine!.applicationDate, other!.status]).toEqual(["OFFER", berlinToday(), "NEW"]);
    const [note] = await db.select().from(notes).where(eq(notes.jobId, job.id));
    expect([note!.text, note!.source]).toEqual(["Gespräch am Montag", "ai"]);
  });

  it("names a likely duplicate without merging", async () => {
    const ctx = ctxFor(me);
    await db
      .update(jobs)
      .set({ title: "Junior Managers Program (Trainee)", company: "Robert Bosch GmbH" })
      .where(eq(jobs.id, job.id));
    await createJob(me, { canonicalUrl: "https://x.io/c", title: "Trainee", company: "Siemens GmbH" });
    const saved = await saveJobForAssistant(ctx, {
      url: "https://y.io/jmp",
      company: "Bosch",
      title: "Bosch Group Junior Managers Program (Trainee)",
    });
    expect(saved.created).toBe(true);
    expect(saved.similar.map((s) => s.id)).toEqual([String(job.id)]);
    expect(saved.message).toContain("nichts wurde zusammengeführt");
    expect(await db.$count(jobs, eq(jobs.ownerId, me.id))).toBe(3);
    // Another employer with the same title is no duplicate ("GmbH" is no shared name), nor is a link alone.
    expect(
      (await saveJobForAssistant(ctx, { url: "https://y.io/t", title: "Trainee", company: "Acme GmbH" })).similar,
    ).toEqual([]);
    expect((await saveJobForAssistant(ctx, { url: "https://y.io/u" })).similar).toEqual([]);
  });
});
