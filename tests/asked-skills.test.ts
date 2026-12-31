// The profile's "Oft gefragt, fehlt im Profil" and its "+ ins Profil",
// against a real database. Requirements come from the
// publisher (no AI), so the Passung is the word match against the profile's skills.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  experiences,
  analysisResults,
  jobAnalysis,
  jobs,
  profiles,
  type JobStatus,
} from "../src/lib/server/db/schema/index.ts";
import { ValidationError } from "../src/lib/server/errors.ts";
import {
  askedSkills,
  jobsWithFit,
  SKILL_NOT_MISSING,
  skillFromJobs,
} from "../src/lib/server/features/analysis/asked.ts";
import { material } from "../src/lib/server/features/analysis/material.ts";
import { publisherFingerprint } from "../src/lib/server/features/analysis/requirements.ts";
import { profilePage } from "../src/lib/server/features/profile/queries.ts";
import { createJob, createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

type User = Awaited<ReturnType<typeof createUser>>;

async function owner(skills = ["Python"]) {
  const user = await createUser();
  await db.insert(profiles).values({ userId: user.id, skills });
  return user;
}

/** A job whose ad asks for `skills` (all required). */
async function analysed(user: User, skills: string[], fields: Partial<typeof jobs.$inferInsert> = {}) {
  const job = await createJob(user, fields);
  const description = `<p>Wir suchen: ${skills.join(", ")}</p>`;
  await db.insert(jobAnalysis).values({ jobId: job.id, status: "ready", description });
  await db.insert(analysisResults).values({
    jobId: job.id,
    kind: "requirements",
    status: "ready",
    inputFingerprint: publisherFingerprint(description),
    data: { required: skills.map((name) => ({ name, category: "tools" as const })), optional: [] },
  });
  return job;
}

async function asked(user: User) {
  const [list, own] = await Promise.all([jobsWithFit(ctxFor(user)), material(db, user.id, { withCv: false })]);
  return askedSkills(list, own).map(({ name, count, gain }) => [name, count, gain]);
}

describe("Oft gefragt, fehlt im Profil", () => {
  it("counts the open applications that ask for a skill and those that miss it", async () => {
    const user = await owner();
    await analysed(user, ["Python", "SQL", "Docker"]);
    await analysed(user, ["sql", "Docker"], { status: "APPLIED" });
    await analysed(user, ["SQL", "Kubernetes"]);
    await analysed(user, ["SQL"], { status: "REJECTED" as JobStatus }); // closed: not counted
    await analysed(user, ["SQL"], { archivedAt: new Date() });
    await analysed(user, ["SQL"], { listingUnavailableAt: new Date() });
    await analysed(user, ["SQL"], { status: "INTERVIEW" as JobStatus }); // not an open application
    await analysed(await owner(), ["Rust"]);
    // "sql" and "SQL" are one skill.
    expect(await asked(user)).toEqual([
      ["SQL", 3, 3],
      ["Docker", 2, 2],
      ["Kubernetes", 1, 1],
    ]);
  });

  it("orders by jobs missing it, then by jobs asking for it, then by name; at most five", async () => {
    const user = await owner();
    await analysed(user, ["Python"]);
    await analysed(user, ["Python", "Go"]);
    expect(await asked(user)).toEqual([["Go", 1, 1]]);
    await analysed(user, ["Zig", "Ada", "Cobol", "Lisp", "Perl", "Rust"]);
    expect((await asked(user)).map(([name]) => name)).toEqual(["Ada", "Cobol", "Go", "Lisp", "Perl"]);
  });

  it("attaches confirmed skills only to the owner's selected experience", async () => {
    const user = await owner();
    const other = await owner();
    await analysed(user, ["SQL"]);
    async function entry(person: User) {
      const [profile] = await db.select().from(profiles).where(eq(profiles.userId, person.id));
      const [row] = await db
        .insert(experiences)
        .values({
          profileId: profile!.id,
          title: "Engineer",
          company: "Acme",
          start: "2020-01-01",
          description: "Tools",
        })
        .returning();
      return row!.id;
    }
    const foreign = await entry(other);
    const own = await entry(user);
    const ctx = ctxFor(user);
    await expect(skillFromJobs(ctx, { name: "SQL", experienceId: foreign })).rejects.toBeInstanceOf(ValidationError);
    expect((await profilePage(ctx)).skills).not.toContain("SQL");
    await skillFromJobs(ctx, { name: "SQL", experienceId: own });
    expect((await profilePage(ctx)).experience[0]?.description).toBe("Tools\nSQL");
    expect((await profilePage(ctxFor(other))).experience[0]?.description).toBe("Tools");
  });

  it("is empty without analysed jobs", async () => {
    const user = await owner();
    await createJob(user);
    expect(await asked(user)).toEqual([]);
  });

  it("shows on the profile page; + ins Profil confirms the skill on a job that asks for it", async () => {
    const user = await owner();
    await analysed(user, ["Python", "SQL"]);
    await analysed(user, ["sql", "Docker"]);
    const ctx = ctxFor(user);
    // Listed under the newest job's spelling.
    expect((await profilePage(ctx)).askedSkills).toEqual([
      { name: "sql", count: 2 },
      { name: "Docker", count: 1 },
    ]);
    expect(await skillFromJobs(ctx, { name: "sql" })).toEqual({ notice: "„sql“ steht jetzt in deinem Profil." });
    const [profile] = await db.select().from(profiles).where(eq(profiles.userId, user.id));
    // Confirmed on the lowest-numbered job, under its spelling.
    expect(profile?.skills).toEqual(["Python", "SQL"]);
    const page = await profilePage(ctx);
    expect(page.askedSkills).toEqual([{ name: "Docker", count: 1 }]);
    expect(page.skills).toContain("SQL");

    for (const name of ["Cobol", "SQL"]) {
      const error = await skillFromJobs(ctx, { name }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).fields).toEqual({ skills: [SKILL_NOT_MISSING] });
    }
    const blank = await skillFromJobs(ctx, { name: " " }).catch((e: unknown) => e);
    expect((blank as ValidationError).fields).toEqual({ skills: ["Bitte einen Skill angeben."] });
    // Another user's jobs are not asked.
    const stranger = ctxFor(await owner([]));
    await expect(skillFromJobs(stranger, { name: "Docker" })).rejects.toBeInstanceOf(ValidationError);
  });
});
