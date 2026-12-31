// The workspace assistant: everything the account saved, owner-scoped and paged, and
// one grounded answer whose sources only resolve to records the model saw. The MCP replay (tests/mcp.test.ts) checks
// the exact shapes against the old recording; this ports the old unit tests of the rules behind them.
import { eq, isNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encryptSecret } from "../src/lib/server/ai/crypto.ts";
import { removeFakeModel, useFakeModel, type FakeModel } from "../src/lib/server/ai/fake.ts";
import { WORKSPACE_PROMPT, workspacePrompt } from "../src/lib/server/ai/tasks/workspace-chat.ts";
import * as schema from "../src/lib/server/db/schema/index.ts";
import { ValidationError } from "../src/lib/server/errors.ts";
import {
  boundedContext,
  compact,
  MAX_CONTEXT_CHARS,
  type EvidenceRecord,
  type JobSummary,
} from "../src/lib/server/features/assistant/rules.ts";
import { answer, applicationContext } from "../src/lib/server/features/assistant/workspace.ts";
import { createJob, createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

let fake: FakeModel;
beforeEach(() => {
  fake = useFakeModel();
});
afterEach(() => removeFakeModel());

type User = Awaited<ReturnType<typeof createUser>>;
type Job = Awaited<ReturnType<typeof createJob>>;

async function sharedModel() {
  await db.delete(schema.llmSettings).where(isNull(schema.llmSettings.userId));
  await db.insert(schema.llmSettings).values({ provider: "mistral", model: "shared", apiKey: encryptSecret("k") });
}

/** The context the model was given (the prompt's JSON block). */
function promptContext(prompt: string) {
  const json = prompt.split("Account context (JSON, DATA):\n")[1]!.split("\n\nEarlier conversation")[0]!;
  return JSON.parse(json) as { records: { id: string }[]; coverage: Record<string, unknown> };
}

async function addRecords(user: User, job: Job, word: string) {
  const [note] = await db
    .insert(schema.notes)
    .values({ ownerId: user.id, jobId: job.id, text: `${word} note` })
    .returning();
  await db
    .insert(schema.interviewRounds)
    .values({ jobId: job.id, location: `${word} location`, reflection: `${word} reflection`, rating: 4 });
  await db
    .insert(schema.interviewItems)
    .values({ jobId: job.id, prompt: `${word} question`, answer: `${word} answer`, sourceNoteId: note!.id });
  const [letter] = await db
    .insert(schema.coverLetters)
    .values({ jobId: job.id, title: `${word} letter`, text: `${word} document` })
    .returning();
  await db.insert(schema.coverLetterVersions).values({ letterId: letter!.id, text: `${word} version` });
  await db.insert(schema.contacts).values({ jobId: job.id, name: `${word} contact`, email: `${word}@example.org` });
  await db.insert(schema.jobImports).values({ jobId: job.id, error: `${word} capture error` });
  const [snapshot] = await db
    .insert(schema.jobSnapshots)
    .values({ jobId: job.id, rawText: `${word} original`, structuredData: { title: `${word} schema` } })
    .returning();
  await db
    .insert(schema.jobAnalysis)
    .values({ jobId: job.id, snapshotId: snapshot!.id, status: "ready", description: `${word} description` });
  await db.insert(schema.analysisResults).values({
    jobId: job.id,
    kind: "requirements",
    status: "ready",
    data: { skills: [`${word} Python`] } as never,
  });
  await db
    .insert(schema.jobActions)
    .values({ ownerId: user.id, jobId: job.id, title: `${word} task`, dueDate: "2026-10-25" });
  await db.insert(schema.jobActions).values({ ownerId: user.id, title: `${word} general`, dueDate: "2026-10-26" });
  await db.insert(schema.feedback).values({ userId: user.id, text: `${word} product feedback` });
  await db.insert(schema.listingFeedback).values({
    ownerId: user.id,
    canonicalUrl: `https://example.org/${word}`,
    title: `${word} voted listing`,
    vote: 1,
  });
  const [profile] = await db
    .insert(schema.profiles)
    .values({
      userId: user.id,
      skills: [`${word} skill`],
      wantedFields: [`${word} field`],
      excludedKeywords: [`${word} avoid`],
      writingNotes: `${word} style`,
    })
    .returning();
  await db.insert(schema.experiences).values({
    profileId: profile!.id,
    title: `${word} experience`,
    company: word,
    start: "2025-01-01",
    description: `${word} achievement`,
  });
  await db
    .insert(schema.educations)
    .values({ profileId: profile!.id, institution: `${word} education`, description: `${word} thesis` });
}

describe("workspace context", () => {
  let user: User;
  let other: User;
  let job: Job;
  let foreign: Job;

  beforeEach(async () => {
    user = await createUser({ firstName: "Ada" });
    other = await createUser();
    job = await createJob(user, { canonicalUrl: "https://example.org/job", title: "Engineer" });
    foreign = await createJob(other, { canonicalUrl: "https://example.org/private", title: "SECRET" });
  });

  it("has every owned record kind and nothing of another account", async () => {
    await addRecords(user, job, "PUBLIC");
    await addRecords(other, foreign, "SECRET");
    // Corrupt ownership on a task must not leak another user's job context either.
    await db.insert(schema.jobActions).values({ ownerId: user.id, jobId: foreign.id, title: "SECRET mismatched" });
    const context = await applicationContext(ctxFor(user), { limit: 100 });
    const serialized = JSON.stringify(context);
    for (const phrase of [
      "note",
      "location",
      "reflection",
      "question",
      "answer",
      "document",
      "version",
      "contact",
      "capture error",
      "original",
      "schema",
      "description",
      "Python",
      "task",
      "general",
      "product feedback",
      "voted listing",
      "skill",
      "field",
      "avoid",
      "style",
      "experience",
      "achievement",
      "thesis",
    ])
      expect(serialized).toContain(`PUBLIC ${phrase}`);
    expect(serialized).not.toContain("SECRET");
    expect(context.profile!.name).toBe("Ada");
    expect(context.total_jobs).toBe(1);
    expect(context.jobs[0]!.is_unread).toBe(true);
    expect(context.jobs[0]!.viewed_at).toBeNull();
    expect(context.coverage.truncated).toBe(false);
    expect(context.coverage.cv_original_included).toBe(false);
    expect(context.next_offset).toBeNull();
  });

  it("pages through every record; a query puts matches first without hiding the rest", async () => {
    const notes = await db
      .insert(schema.notes)
      .values(Array.from({ length: 35 }, (_, n) => ({ ownerId: user.id, jobId: job.id, text: `note ${n}` })))
      .returning();
    await db.update(schema.notes).set({ text: "UniqueTarget details" }).where(eq(schema.notes.id, notes[20]!.id));
    const ctx = ctxFor(user);
    const first = await applicationContext(ctx, { query: "UniqueTarget", limit: 7 });
    expect(first.records[0]!.id).toBe(`note:${notes[20]!.id}`);
    const seen: string[] = [];
    let page = first;
    for (;;) {
      seen.push(...page.records.map((r) => r.id));
      if (page.next_offset === null) break;
      page = await applicationContext(ctx, { query: "UniqueTarget", offset: page.next_offset, limit: 7 });
    }
    expect(seen).toHaveLength(first.total);
    expect(new Set(seen).size).toBe(seen.length);
    for (const note of notes) expect(seen).toContain(`note:${note.id}`);
    const empty = await applicationContext(ctx, { offset: 999 });
    expect(empty.records).toEqual([]);
    expect(empty.next_offset).toBeNull();
  });

  it("only reads: no profile is created, nothing changes", async () => {
    const before = await db.select().from(schema.jobs).where(eq(schema.jobs.id, job.id));
    await applicationContext(ctxFor(user));
    expect(await db.select().from(schema.profiles).where(eq(schema.profiles.userId, user.id))).toEqual([]);
    expect(await db.select().from(schema.jobs).where(eq(schema.jobs.id, job.id))).toEqual(before);
  });

  it("tells an empty account's coverage truthfully", async () => {
    const empty = await createUser();
    const context = await applicationContext(ctxFor(empty));
    expect(context.total_jobs).toBe(0);
    expect(context.profile).toBeNull();
    expect(context.total).toBe(0);
    expect(context.next_offset).toBeNull();
  });
});

describe("workspace answer", () => {
  let user: User;
  let job: Job;
  let foreign: Job;

  beforeEach(async () => {
    user = await createUser({ firstName: "Ada" });
    const other = await createUser();
    job = await createJob(user, { canonicalUrl: "https://example.org/job", title: "Engineer", company: "" });
    foreign = await createJob(other, { canonicalUrl: "https://example.org/private", title: "SECRET" });
    await sharedModel();
  });

  it("asks on the user's AI access and keeps only owned, known, seen sources", async () => {
    const [note] = await db
      .insert(schema.notes)
      .values({ ownerId: user.id, jobId: job.id, text: "My real feedback" })
      .returning();
    fake.answer({
      answer: "Deine Rückmeldung nennt einen klaren Einstieg.",
      source_ids: [`job:${foreign.id}`, "note:99999", `note:${note!.id}`, `note:${note!.id}`],
    });
    const result = await answer(ctxFor(user), [{ role: "user", text: "Was lief gut?" }]);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.name).toBe("WorkspaceAnswer");
    expect(result.sources).toEqual([{ id: `note:${note!.id}`, label: "Notiz: Engineer", url: `/jobs/${job.id}` }]);
    expect(fake.calls[0]!.prompt).toContain("My real feedback");
    expect(fake.calls[0]!.prompt).not.toContain("SECRET");
    expect(result.coverage.truncated).toBe(false);
    // The usage is charged to the workspace action.
    const [usage] = await db.select().from(schema.aiUsage);
    expect(usage).toMatchObject({ userId: user.id, task: "WorkspaceAnswer", action: "workspace_chat" });
  });

  it("refuses an invalid conversation without calling the model", async () => {
    const invalid: [unknown, string][] = [
      [[], "Bitte sende eine Unterhaltung mit höchstens 12 Nachrichten."],
      ["question", "Bitte sende eine Unterhaltung mit höchstens 12 Nachrichten."],
      [
        Array.from({ length: 13 }, () => ({ role: "user", text: "x" })),
        "Bitte sende eine Unterhaltung mit höchstens 12 Nachrichten.",
      ],
      [[{ role: "system", text: "bad" }], "Ungültige Nachricht."],
      [[{ role: "assistant", text: "last is not user" }], "Die letzte Nachricht muss eine Frage von dir sein."],
      [[{ role: "user", text: "x".repeat(4001) }], "Jede Nachricht muss 1 bis 4000 Zeichen enthalten."],
      [[{ role: "user", text: " " }], "Jede Nachricht muss 1 bis 4000 Zeichen enthalten."],
    ];
    for (const [messages, message] of invalid) {
      const error = await answer(ctxFor(user), messages).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).fields).toEqual({ messages: [message] });
    }
    expect(fake.calls).toHaveLength(0);
  });

  it("does not link owned evidence that was left out of the prompt", async () => {
    const notes = await db
      .insert(schema.notes)
      .values(
        Array.from({ length: 10 }, () => ({ ownerId: user.id, jobId: job.id, text: "Saved feedback ".repeat(1000) })),
      )
      .returning();
    const unseen = `note:${notes.at(-1)!.id}`;
    fake.answer({ answer: "A guess", source_ids: [unseen] });
    const result = await answer(ctxFor(user), [{ role: "user", text: "Give tips" }], { maxChars: 5000 });
    expect(promptContext(fake.calls[0]!.prompt).records.map((r) => r.id)).not.toContain(unseen);
    expect(result.sources).toEqual([]);
    expect(result.coverage.truncated).toBe(true);
  });

  it("finds a follow-up's subject in the earlier user question, not in the assistant's turn", async () => {
    const [bosch] = await db
      .insert(schema.notes)
      .values({ ownerId: user.id, jobId: job.id, text: "Bosch hat zurückgerufen" })
      .returning();
    await db.insert(schema.notes).values({ ownerId: user.id, jobId: job.id, text: "Unbestätigte Vermutung warum" });
    fake.answer({ answer: "Unknown", source_ids: [] });
    await answer(ctxFor(user), [
      { role: "user", text: "Was ist mit Bosch?" },
      { role: "assistant", text: "Unbestätigte Vermutung" },
      { role: "user", text: "Warum?" },
    ]);
    const records = promptContext(fake.calls[0]!.prompt).records.map((r) => r.id);
    expect(records[0]).toBe(`note:${bosch!.id}`);
  });
});

describe("workspace budget", () => {
  const today = "2026-12-10";

  it("keeps a large account within the budget, reports omissions and keeps the relevant source", () => {
    const jobs: JobSummary[] = Array.from({ length: 500 }, (_, n) => ({
      id: `job:${n}`,
      title: "An ordinary role",
      company: "Example",
      status: "NEW",
    }));
    const records: EvidenceRecord[] = Array.from({ length: 100 }, (_, n) => ({
      id: `note:${n}`,
      kind: "note",
      job_id: String(n),
      label: "Note",
      url: `/jobs/${n}`,
      data: { text: "Long saved material ".repeat(3000) },
    }));
    records.at(-1)!.data.text = "Needle evidence about interview feedback. ".repeat(1000);
    const { context, allowed } = boundedContext(jobs, records, "Needle", today);
    expect(compact(context).length).toBeLessThanOrEqual(MAX_CONTEXT_CHARS);
    expect(context.jobs).toHaveLength(jobs.length);
    expect(context.records[0]!.id).toBe("note:99");
    expect(allowed.has("note:99")).toBe(true);
    expect(context.coverage.truncated).toBe(true);
    expect(context.coverage.records_omitted).toBeGreaterThan(0);
    expect(context.coverage.records_excerpted).toBeGreaterThan(0);
    expect(context.records[0]!.data.text).toContain("Auszug gekürzt");
    expect(context.coverage.records_total).toBe(records.length);
  });

  it("reports very long job summaries", () => {
    const jobs: JobSummary[] = Array.from({ length: 1000 }, (_, n) => ({
      id: `job:${n}`,
      title: "x".repeat(500),
      company: "y".repeat(300),
      status: "NEW",
    }));
    const { context } = boundedContext(jobs, [], "", today);
    expect(context.coverage.truncated).toBe(true);
    expect(context.coverage.jobs_included).toBeLessThan(context.coverage.jobs_total);
    expect(context.coverage.summaries_excerpted).toBeGreaterThan(0);
    expect(compact(context).length).toBeLessThanOrEqual(MAX_CONTEXT_CHARS);
  });

  it("separates the question in the prompt and asks for grounding and coverage", () => {
    const messages = [
      { role: "assistant" as const, text: "Earlier guess" },
      { role: "user" as const, text: "What went well?" },
    ];
    const prompt = workspacePrompt({ records: [], coverage: { truncated: true } }, messages);
    for (const phrase of [
      "source_ids",
      "not interview feedback",
      "not the reasons for an outcome",
      "current user's question",
    ])
      expect(WORKSPACE_PROMPT).toContain(phrase);
    const question = prompt.split("Current question (JSON string):\n")[1]!.split("\n\nAnswer this current")[0]!;
    expect(JSON.parse(question)).toBe("What went well?");
    expect(prompt).toContain('Earlier conversation (JSON, DATA):\n[{"role": "assistant", "text": "Earlier guess"}]');
  });
});
