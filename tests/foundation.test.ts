// Phase 0: proves the foundations every feature builds on — migrations, the shared test setup, row locks on a real
// Postgres, and the queue's keyed, retried tasks with the inline test mode.
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { users } from "../src/lib/server/db/schema/index.ts";
import { defineTask, drain, enqueue, getBoss, stopBoss } from "../src/lib/server/queue/boss.ts";
import { createUser, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

describe("database", () => {
  it("runs on PostgreSQL 18 or newer", async () => {
    const { rows } = await db.execute<{ server_version_num: string }>(sql`show server_version_num`);
    expect(Number(rows[0]?.server_version_num)).toBeGreaterThanOrEqual(180000);
  });

  it("creates users through the factory with database defaults", async () => {
    const user = await createUser({ firstName: "Ada" });
    expect(user.id).toBeTypeOf("number");
    expect(user.calendarFeedVersion).toMatch(/^[0-9a-f-]{36}$/);
    expect(user.isActive).toBe(true);
  });

  it("serialises concurrent read-modify-writes with a row lock", async () => {
    const user = await createUser();
    // Eight parallel transactions each append one character under `for update`; none may be lost.
    await Promise.all(
      Array.from({ length: 8 }, () =>
        db.transaction(async (tx) => {
          const [row] = await tx.select().from(users).where(eq(users.id, user.id)).for("update");
          await new Promise((resolve) => setTimeout(resolve, 5));
          await tx
            .update(users)
            .set({ lastName: `${row?.lastName ?? ""}x` })
            .where(eq(users.id, user.id));
        }),
      ),
    );
    const [row] = await db.select().from(users).where(eq(users.id, user.id));
    expect(row?.lastName).toBe("xxxxxxxx");
  });
});

describe("queue", () => {
  const runs: string[] = [];
  let failuresLeft = 0;
  const greet = defineTask<{ userId: number }>({
    name: "test-greet",
    retryDelay: 1,
    async handler({ userId }) {
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        throw new Error("temporary failure");
      }
      runs.push(`greet:${userId}`);
      await db.update(users).set({ firstName: "Gegrüßt" }).where(eq(users.id, userId));
    },
  });

  afterAll(() => stopBoss({ graceful: false }));

  it("runs an enqueued task inline in test mode", async () => {
    const user = await createUser();
    await getBoss();
    expect(await enqueue(greet, { userId: user.id }, { key: `greet:${user.id}` })).toBeTruthy();
    expect(await drain(greet)).toBe(1);
    const [row] = await db.select().from(users).where(eq(users.id, user.id));
    expect(row?.firstName).toBe("Gegrüßt");
  });

  it("does not queue the same key twice while one is waiting", async () => {
    runs.length = 0;
    const first = await enqueue(greet, { userId: 1 }, { key: "greet:dup" });
    const second = await enqueue(greet, { userId: 1 }, { key: "greet:dup" });
    expect(first).toBeTruthy();
    expect(second).toBeNull();
    await drain(greet);
    expect(runs).toEqual(["greet:1"]);
  });

  it("keeps a failed job for retry with its error", async () => {
    failuresLeft = 1;
    const id = await enqueue(greet, { userId: 2 }, { key: "greet:retry" });
    await drain(greet);
    const job = await (await getBoss()).getJobById<{ userId: number }>(greet.name, id ?? "");
    expect(job?.state).toBe("retry");
    expect(job?.output).toEqual({ message: "Error: temporary failure" });
  });
});
