// Shared helpers for integration tests: one database per run (see global-setup.ts), emptied between tests.
import { sql } from "drizzle-orm";
import { afterAll, beforeEach } from "vitest";
import type { Ctx } from "../src/lib/server/context.ts";
import { closeDb, getDb } from "../src/lib/server/db/client.ts";
import { jobs, users } from "../src/lib/server/db/schema/index.ts";

export const db = getDb();

type User = typeof users.$inferSelect;

let created = 0;

/** Factory: a user with a unique, confirmed e-mail. */
export async function createUser(overrides: Partial<typeof users.$inferInsert> = {}): Promise<User> {
  created += 1;
  const email = overrides.email ?? `user${created}@example.com`;
  const [user] = await db
    .insert(users)
    .values({ email, emailVerified: true, ...overrides })
    .returning();
  if (!user) throw new Error("user not created");
  return user;
}

/** Factory: a job of `owner`. */
export async function createJob(owner: User, overrides: Partial<typeof jobs.$inferInsert> = {}) {
  created += 1;
  const [job] = await db
    .insert(jobs)
    .values({ ownerId: owner.id, canonicalUrl: `https://example.com/jobs/${created}`, title: "Stelle", ...overrides })
    .returning();
  if (!job) throw new Error("job not created");
  return job;
}

/** The context a query or command gets for `user`. */
export function ctxFor(user: User): Ctx {
  return {
    db,
    user: {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      isStaff: user.isStaff,
    },
  };
}

/** Empties every app table (not the queue schema) before each test of the calling file. */
export function useCleanDatabase() {
  beforeEach(async () => {
    const { rows } = await db.execute<{ tablename: string }>(
      sql`select tablename from pg_tables where schemaname = 'public'`,
    );
    if (rows.length) {
      const list = rows.map((row) => `"${row.tablename}"`).join(", ");
      await db.execute(sql.raw(`truncate ${list} restart identity cascade`));
    }
  });
  afterAll(closeDb);
}
