import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as schema from "../src/lib/server/db/schema/index.ts";
import { seedDemo } from "../src/lib/server/features/accounts/demo.ts";
import { checkPassword } from "../src/lib/server/features/accounts/credentials.ts";
import { sweep } from "../src/lib/server/features/jobs/tasks.ts";
import { createJob, createUser, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

describe("demo seed", () => {
  it("recreates the demo account without touching other users", async () => {
    const other = await createUser();
    await createJob(other);
    await seedDemo(db, { password: "demo" });
    const { user } = await seedDemo(db, { password: "demo" });
    // The seeded analyses are what the parser makes of the snapshots: the worker has nothing to redo.
    expect(await sweep()).toEqual({ fetch: 0, parse: 0 });

    expect(await db.select().from(schema.users).where(eq(schema.users.email, "demo@example.com"))).toHaveLength(1);
    const demoJobs = await db.select().from(schema.jobs).where(eq(schema.jobs.ownerId, user.id));
    expect(demoJobs).toHaveLength(8);
    expect(new Set(demoJobs.map((job) => job.status))).toEqual(
      new Set(["NEW", "APPLIED", "INTERVIEW", "OFFER", "REJECTED"]),
    );
    expect(await db.select().from(schema.jobAnalysis)).toHaveLength(8);
    expect(await db.select().from(schema.contacts)).toHaveLength(2);
    expect(await db.select().from(schema.notes)).toHaveLength(3);
    const tasks = await db.select().from(schema.jobActions);
    expect(tasks).toHaveLength(5);
    expect(tasks.filter((task) => task.isInterview).map((task) => task.dueTime)).toEqual(["10:00:00"]);
    expect(await checkPassword(db, user.id, "demo")).toBe(true);
    expect(await db.select().from(schema.jobs).where(eq(schema.jobs.ownerId, other.id))).toHaveLength(1);
  });
});
