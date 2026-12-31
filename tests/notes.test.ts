// Notes: the job page's Notizen card and the Notizen page:
// what each lists, adding with limits and retries, editing, moving, deleting, owner scoping, and the two routes.
import { randomUUID } from "node:crypto";
import type { Cookies } from "@sveltejs/kit";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { idempotencyKeys, notes } from "../src/lib/server/db/schema/index.ts";
import { NotFoundError, ValidationError } from "../src/lib/server/errors.ts";
import { addNote, deleteNote, editNote, kindFor } from "../src/lib/server/features/notes/commands.ts";
import { jobNotes, notesPage } from "../src/lib/server/features/notes/queries.ts";
import { KEY_REUSED } from "../src/lib/server/idempotency.ts";
import { actions as jobNoteActions, load as jobNotesLoad } from "../src/routes/(app)/jobs/[id]/notes/+page.server.ts";
import { actions as notesActions, load as notesLoad } from "../src/routes/(app)/notizen/+page.server.ts";
import { createJob, createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

type User = Awaited<ReturnType<typeof createUser>>;

const LIMITS = ["LIMIT_NOTE", "LIMIT_NOTES_PER_JOB", "LIMIT_LOOSE_NOTES_PER_USER"];
afterEach(() => {
  for (const name of LIMITS) delete process.env[name];
});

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

/** A note row written directly (other writers: the Gespräch tab, MCP, the AI). */
async function insertNote(owner: User, fields: Partial<typeof notes.$inferInsert> = {}) {
  const [note] = await db
    .insert(notes)
    .values({ ownerId: owner.id, text: "Notiz", ...fields })
    .returning();
  return note!;
}

const stored = async (id: number) => (await db.select().from(notes).where(eq(notes.id, id)))[0];

describe("job page notes", () => {
  it("lists the user's own notes with text, pinned first, then newest", async () => {
    const user = await createUser();
    const job = await createJob(user);
    const other = await createJob(user);
    const day = (n: number) => new Date(`2026-12-0${n}T10:00:00Z`);
    const old = await insertNote(user, { jobId: job.id, text: "alt", createdAt: day(1) });
    const pinned = await insertNote(user, { jobId: job.id, text: "angeheftet", pinned: true, createdAt: day(2) });
    const fresh = await insertNote(user, { jobId: job.id, text: "neu", createdAt: day(3) });
    const talk = await insertNote(user, { jobId: job.id, text: "Gespräch", isInterview: true, createdAt: day(4) });
    const link = await insertNote(user, {
      jobId: job.id,
      text: "https://example.com",
      kind: "link",
      createdAt: day(5),
    });
    await insertNote(user, { jobId: job.id, text: "KI-Vorbereitung", source: "ai", isInterview: true });
    await insertNote(user, { jobId: job.id, text: "per MCP", source: "ai" });
    await insertNote(user, { jobId: job.id, text: " \n ", title: "Nur Titel" });
    await insertNote(user, { jobId: other.id, text: "andere Stelle" });
    await insertNote(user, { text: "ohne Zuordnung" });

    const listed = await jobNotes(ctxFor(user), job.id);
    expect(listed.map((note) => note.id)).toEqual([pinned.id, link.id, talk.id, fresh.id, old.id]);
    expect(listed.find((note) => note.id === talk.id)).toMatchObject({ isInterview: true, pinned: false });
    expect(Object.keys(listed[0]!).sort()).toEqual(["createdAt", "id", "isInterview", "pinned", "text"]);
  });

  it("is a 404 for a job of someone else", async () => {
    const [user, stranger] = [await createUser(), await createUser()];
    const job = await createJob(stranger);
    await expect(jobNotes(ctxFor(user), job.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(addNote(ctxFor(user), { job: job.id, text: "x" })).rejects.toBeInstanceOf(NotFoundError);
    expect(await db.select().from(notes)).toHaveLength(0);
  });

  it("adds a trimmed note; a URL makes it a link", async () => {
    const user = await createUser();
    const job = await createJob(user);
    const { note, replayed } = await addNote(ctxFor(user), { job: String(job.id), text: "  Gehalt erfragen \n" });
    expect(replayed).toBe(false);
    expect(note).toMatchObject({ text: "Gehalt erfragen", kind: "note", pinned: false, job: { id: job.id } });
    const link = await addNote(ctxFor(user), { job: job.id, text: "Siehe https://example.com/a." });
    expect(link.note.kind).toBe("link");
    expect(kindFor("C# und x.de")).toBe("note");
    expect((await jobNotes(ctxFor(user), job.id)).map((row) => row.text)).toEqual([
      "Siehe https://example.com/a.",
      "Gehalt erfragen",
    ]);
  });

  it("refuses an empty or too long note", async () => {
    const user = await createUser();
    const job = await createJob(user);
    expect(await fieldErrors(() => addNote(ctxFor(user), { job: job.id, text: "  \n" }))).toEqual({
      text: ["Schreib etwas in die Notiz."],
    });
    process.env.LIMIT_NOTE = "10";
    expect(await fieldErrors(() => addNote(ctxFor(user), { job: job.id, text: "x".repeat(11) }))).toEqual({
      text: ["Bitte sicherstellen, dass der Wert aus höchstens 10 Zeichen besteht. (Er besteht aus 11 Zeichen.)"],
    });
    expect(await fieldErrors(() => addNote(ctxFor(user), { job: "abc", text: "x" }))).toEqual({
      job: ["Bitte eine ganze Zahl eingeben."],
    });
    expect(await fieldErrors(() => addNote(ctxFor(user), { job: job.id, text: "x", key: "nope" }))).toEqual({
      key: ["Ungültiger Schlüssel."],
    });
  });

  it("allows 30 notes per job, counting every note on it", async () => {
    process.env.LIMIT_NOTES_PER_JOB = "3";
    const user = await createUser();
    const job = await createJob(user);
    await insertNote(user, { jobId: job.id, source: "ai", isInterview: true });
    await addNote(ctxFor(user), { job: job.id, text: "eins" });
    await addNote(ctxFor(user), { job: job.id, text: "zwei" });
    expect(await fieldErrors(() => addNote(ctxFor(user), { job: job.id, text: "drei" }))).toEqual({
      text: ["Höchstens 3 Notizen pro Stelle. Lösche zuerst ältere."],
    });
    delete process.env.LIMIT_NOTES_PER_JOB;
    expect((await addNote(ctxFor(user), { job: job.id, text: "drei" })).replayed).toBe(false);
  });

  it("answers a retry with the note saved before, even at the limit", async () => {
    process.env.LIMIT_NOTES_PER_JOB = "1";
    const user = await createUser();
    const job = await createJob(user);
    const key = randomUUID();
    const first = await addNote(ctxFor(user), { job: job.id, text: "Einmal", key });
    const retry = await addNote(ctxFor(user), { job: job.id, text: "Einmal", key });
    expect(retry).toEqual({ note: first.note, replayed: true });
    expect(await db.select().from(notes)).toHaveLength(1);
  });

  it("applies a changed draft sent with the same key to the saved note", async () => {
    const user = await createUser();
    const job = await createJob(user);
    const key = randomUUID();
    const first = await addNote(ctxFor(user), { job: job.id, text: "Original", key });
    const retry = await addNote(ctxFor(user), { job: job.id, text: "Neuer Entwurf https://x.de", key });
    expect(retry.replayed).toBe(true);
    expect(retry.note).toMatchObject({ id: first.note.id, text: "Neuer Entwurf https://x.de", kind: "link" });
    expect(await db.select().from(notes)).toHaveLength(1);
    // The key belongs to this job's note: another job, or the Gespräch tab, cannot reuse it.
    const other = await createJob(user);
    expect(await fieldErrors(() => addNote(ctxFor(user), { job: other.id, text: "x", key }))).toEqual({
      key: [KEY_REUSED],
    });
    expect(
      await fieldErrors(() =>
        addNote(ctxFor(user), { job: job.id, text: "Neuer Entwurf https://x.de", key }, { interview: true }),
      ),
    ).toEqual({ key: [KEY_REUSED] });
  });

  it("keeps a failed add retryable with the same key", async () => {
    process.env.LIMIT_NOTES_PER_JOB = "0";
    const user = await createUser();
    const job = await createJob(user);
    const key = randomUUID();
    await expect(addNote(ctxFor(user), { job: job.id, text: "x", key })).rejects.toBeInstanceOf(ValidationError);
    expect(await db.select().from(idempotencyKeys)).toHaveLength(0);
    delete process.env.LIMIT_NOTES_PER_JOB;
    expect((await addNote(ctxFor(user), { job: job.id, text: "x", key })).replayed).toBe(false);
  });

  it("marks notes from the Gespräch tab", async () => {
    const user = await createUser();
    const job = await createJob(user);
    const { note } = await addNote(ctxFor(user), { job: job.id, text: "Lief gut" }, { interview: true });
    expect(note.isInterview).toBe(true);
    expect((await jobNotes(ctxFor(user), job.id))[0]).toMatchObject({ id: note.id, isInterview: true });
  });

  it("edits text and pin within the job; whitespace-only text empties the note", async () => {
    const user = await createUser();
    const job = await createJob(user);
    const other = await createJob(user);
    const { note } = await addNote(ctxFor(user), { job: job.id, text: "Erst" });
    const elsewhere = await insertNote(user, { jobId: other.id, text: "Woanders" });
    const ai = await insertNote(user, { jobId: job.id, text: "KI", source: "ai" });
    const scope = { jobId: job.id };

    const edited = await editNote(ctxFor(user), { id: String(note.id), text: "  Zweit  ", pinned: "true" }, scope);
    expect(edited).toMatchObject({ id: note.id, text: "  Zweit  ", pinned: true });
    expect((await stored(note.id))?.kind).toBe("note");
    await editNote(ctxFor(user), { id: note.id, pinned: "false" }, scope);
    expect((await stored(note.id))?.pinned).toBe(false);

    expect(await fieldErrors(() => editNote(ctxFor(user), { id: note.id }, scope))).toEqual({
      text: ["Bitte Text oder Anheften angeben."],
    });
    await expect(editNote(ctxFor(user), { id: elsewhere.id, text: "x" }, scope)).rejects.toBeInstanceOf(NotFoundError);
    await expect(editNote(ctxFor(user), { id: ai.id, text: "x" }, scope)).rejects.toBeInstanceOf(NotFoundError);

    expect(await editNote(ctxFor(user), { id: note.id, text: " \n " }, scope)).toBeNull();
    expect((await stored(note.id))?.text).toBe("");
    expect(await jobNotes(ctxFor(user), job.id)).toEqual([]);
  });

  it("deletes within the job only", async () => {
    const user = await createUser();
    const job = await createJob(user);
    const other = await createJob(user);
    const { note } = await addNote(ctxFor(user), { job: job.id, text: "weg" });
    const elsewhere = await insertNote(user, { jobId: other.id });
    await expect(deleteNote(ctxFor(user), { id: elsewhere.id }, { jobId: job.id })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(await deleteNote(ctxFor(user), { id: String(note.id) }, { jobId: job.id })).toEqual({ deleted: note.id });
    expect(await stored(note.id)).toBeUndefined();
    await expect(deleteNote(ctxFor(user), { id: note.id }, { jobId: job.id })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("Notizen page", () => {
  it("lists every visible note with its job, and the active jobs to file under", async () => {
    const user = await createUser();
    const stranger = await createUser();
    const job = await createJob(user, { company: "Acme", title: "Data Scientist" });
    const archived = await createJob(user, { company: "Archiv GmbH", archivedAt: new Date() });
    await createJob(stranger);
    const day = (n: number) => new Date(`2026-12-0${n}T10:00:00Z`);
    const filed = await insertNote(user, { jobId: archived.id, text: "Archiviert", createdAt: day(1) });
    const loose = await insertNote(user, { title: "Nur Titel", text: "", createdAt: day(2) });
    const pinned = await insertNote(user, { jobId: job.id, text: "Oben", pinned: true, createdAt: day(1) });
    const mcp = await insertNote(user, { jobId: job.id, text: "per MCP", source: "ai", createdAt: day(3) });
    await insertNote(user, { jobId: job.id, text: "KI-Vorbereitung", source: "ai", isInterview: true });
    await insertNote(user, { text: "", title: "" });
    await insertNote(stranger, { text: "fremd" });

    const page = await notesPage(ctxFor(user), new Date("2026-12-03T23:30:00Z"));
    expect(page.notes.map((note) => note.id)).toEqual([pinned.id, mcp.id, loose.id, filed.id]);
    expect(page.notes[0]).toEqual({
      id: pinned.id,
      kind: "note",
      title: "",
      text: "Oben",
      pinned: true,
      createdAt: day(1),
      isInterview: false,
      job: { id: job.id, company: "Acme", title: "Data Scientist" },
    });
    expect(page.notes.find((note) => note.id === loose.id)?.job).toBeNull();
    expect(page.notes.find((note) => note.id === filed.id)?.job?.company).toBe("Archiv GmbH");
    expect(page.jobs).toEqual([{ id: job.id, company: "Acme", title: "Data Scientist" }]);
    expect(page.today).toBe("2026-12-04"); // Berlin is an hour ahead
  });

  it("adds notes with or without a job, with a title, within the limits", async () => {
    process.env.LIMIT_LOOSE_NOTES_PER_USER = "2";
    const user = await createUser();
    const job = await createJob(user);
    const titled = await addNote(ctxFor(user), { title: "  Messe ", text: "", job: "" });
    expect(titled.note).toMatchObject({ title: "Messe", text: "", job: null, kind: "note" });
    await addNote(ctxFor(user), { text: "https://example.com/job/1" });
    expect(await fieldErrors(() => addNote(ctxFor(user), { text: "drei" }))).toEqual({
      text: ["Höchstens 2 Notizen ohne Zuordnung. Lösche zuerst ältere."],
    });
    // Notes on a job don't count against the loose ones.
    expect((await addNote(ctxFor(user), { text: "auf Stelle", job: job.id })).note.job?.id).toBe(job.id);
    expect(await fieldErrors(() => addNote(ctxFor(user), { title: " ", text: "" }))).toEqual({
      text: ["Schreib etwas in die Notiz."],
    });
    expect(await fieldErrors(() => addNote(ctxFor(user), { title: "x".repeat(201) }))).toEqual({
      title: ["Bitte sicherstellen, dass der Wert aus höchstens 200 Zeichen besteht. (Er besteht aus 201 Zeichen.)"],
    });
  });

  it("edits only the fields sent and moves notes between jobs within the limits", async () => {
    const user = await createUser();
    const job = await createJob(user, { company: "Acme" });
    const full = await createJob(user);
    const { note } = await addNote(ctxFor(user), { text: "Frau M.\nRecruiting" });

    const titled = await editNote(ctxFor(user), { id: note.id, title: "  Kontakt " });
    expect(titled).toMatchObject({ title: "Kontakt", text: "Frau M.\nRecruiting", pinned: false, job: null });
    const moved = await editNote(ctxFor(user), { id: note.id, job: String(job.id) });
    expect(moved?.job).toEqual({ id: job.id, company: "Acme", title: "Stelle" });

    process.env.LIMIT_NOTES_PER_JOB = "1";
    await insertNote(user, { jobId: full.id });
    expect(await fieldErrors(() => editNote(ctxFor(user), { id: note.id, job: full.id }))).toEqual({
      job: ["Höchstens 1 Notizen pro Stelle. Lösche zuerst ältere."],
    });
    // Staying on its job is no move: no limit check.
    expect((await editNote(ctxFor(user), { id: note.id, job: job.id, pinned: true }))?.pinned).toBe(true);

    process.env.LIMIT_LOOSE_NOTES_PER_USER = "0";
    expect(await fieldErrors(() => editNote(ctxFor(user), { id: note.id, job: "" }))).toEqual({
      job: ["Höchstens 0 Notizen ohne Zuordnung. Lösche zuerst ältere."],
    });
    delete process.env.LIMIT_LOOSE_NOTES_PER_USER;
    expect((await editNote(ctxFor(user), { id: note.id, job: "" }))?.job).toBeNull();
  });

  it("keeps other users' notes and jobs out of reach", async () => {
    const [user, stranger] = [await createUser(), await createUser()];
    const theirs = await insertNote(stranger, { text: "fremd" });
    const theirJob = await createJob(stranger);
    const { note } = await addNote(ctxFor(user), { text: "meins" });
    await expect(editNote(ctxFor(user), { id: theirs.id, text: "x" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteNote(ctxFor(user), { id: theirs.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(editNote(ctxFor(user), { id: note.id, job: theirJob.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(addNote(ctxFor(user), { text: "x", job: theirJob.id })).rejects.toBeInstanceOf(NotFoundError);
    const prep = await insertNote(user, { text: "KI", source: "ai", isInterview: true });
    await expect(deleteNote(ctxFor(user), { id: prep.id })).rejects.toBeInstanceOf(NotFoundError);
    expect((await stored(theirs.id))?.text).toBe("fremd");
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

/** A form post by `user` to `path`; `enhanced` like JobNotes' fetch (header x-sveltekit-action). */
function post(user: User | null, path: string, fields: Record<string, string>, { enhanced = true, params = {} } = {}) {
  const url = new URL(`http://app.test${path}`);
  const { jar, cookies } = fakeCookies();
  const headers = enhanced ? { "x-sveltekit-action": "true", accept: "application/json" } : undefined;
  return {
    jar,
    event: {
      request: new Request(url, { method: "POST", body: new URLSearchParams(fields), headers }),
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
  it("/notizen loads the page and runs one command per action", async () => {
    const user = await createUser();
    const key = randomUUID();
    const data = await notesLoad(post(user, "/notizen", {}).event);
    expect((await data.content).notes).toEqual([]);

    const added = await notesActions.add(post(user, "/notizen?/add", { text: "Hallo #Messe", key }).event);
    expect(added).toMatchObject({
      op: "add",
      notice: "Notiz gespeichert.",
      replayed: false,
      note: { text: "Hallo #Messe" },
    });
    const id = String((added as { note: { id: number } }).note.id);
    expect(await notesActions.add(post(user, "/notizen?/add", { text: "Hallo #Messe", key }).event)).toMatchObject({
      replayed: true,
    });
    const failed = await notesActions.add(post(user, "/notizen?/add", { text: " ", op: "add" }).event);
    expect(failed).toMatchObject({
      status: 400,
      data: { errors: { text: ["Schreib etwas in die Notiz."] }, values: { op: "add" } },
    });
    expect(await notesActions.edit(post(user, "/notizen?/edit", { id, pinned: "true" }).event)).toMatchObject({
      op: "edit",
      note: { pinned: true },
    });
    expect(await notesActions.delete(post(user, "/notizen?/delete", { id }).event)).toEqual({
      op: "delete",
      notice: "Notiz gelöscht.",
      deleted: Number(id),
    });
    expect(await thrown(() => notesActions.delete(post(user, "/notizen?/delete", { id }).event))).toMatchObject({
      status: 404,
    });
    expect(await thrown(() => notesLoad(post(null, "/notizen", {}).event))).toMatchObject({
      status: 303,
      location: "/login?next=%2Fnotizen",
    });
  });

  it("/jobs/<id>/notes answers JobNotes with action results and plain posts with a redirect and a toast", async () => {
    const user = await createUser();
    const job = await createJob(user);
    const params = { id: String(job.id) };
    const path = `/jobs/${job.id}/notes`;
    const added = await jobNoteActions.add(
      post(user, `${path}?/add`, { text: "Neu", title: "ignoriert", key: randomUUID() }, { params }).event,
    );
    expect(added).toMatchObject({ op: "add", replayed: false });
    const [note] = await jobNotes(ctxFor(user), job.id);
    expect(note?.text).toBe("Neu");
    expect((await stored(note!.id))?.title).toBe("");

    expect(
      await jobNoteActions.edit(
        post(user, `${path}?/edit`, { id: String(note!.id), pinned: "true" }, { params }).event,
      ),
    ).toEqual({ op: "edit", notice: "Gespeichert", id: note!.id });
    expect(await jobNoteActions.add(post(user, `${path}?/add`, { text: "" }, { params }).event)).toMatchObject({
      status: 400,
      data: { errors: { text: ["Schreib etwas in die Notiz."] } },
    });

    // Without JavaScript: back to the job page, the message as a toast.
    const plain = post(user, `${path}?/delete`, { id: String(note!.id) }, { params, enhanced: false });
    expect(await thrown(() => jobNoteActions.delete(plain.event))).toMatchObject({
      status: 303,
      location: `/jobs/${job.id}#notizen`,
    });
    expect(JSON.parse(plain.jar.get("flash") ?? "[]")).toEqual([{ text: "Notiz gelöscht", kind: "success" }]);
    const invalid = post(user, `${path}?/add`, { text: " " }, { params, enhanced: false });
    await thrown(() => jobNoteActions.add(invalid.event));
    expect(JSON.parse(invalid.jar.get("flash") ?? "[]")).toEqual([
      { text: "Schreib etwas in die Notiz.", kind: "error" },
    ]);

    // Another user's job, a bad id, and the page itself.
    const stranger = await createUser();
    expect(
      await thrown(() => jobNoteActions.add(post(stranger, `${path}?/add`, { text: "x" }, { params }).event)),
    ).toMatchObject({ status: 404 });
    expect(
      await thrown(() =>
        jobNoteActions.add(post(user, "/jobs/x/notes?/add", { text: "x" }, { params: { id: "x" } }).event),
      ),
    ).toMatchObject({ status: 404 });
    expect(await thrown(() => jobNotesLoad({ params } as never))).toMatchObject({
      status: 303,
      location: `/jobs/${job.id}#notizen`,
    });
  });
});
