// The one retry-safety helper (brief rule 9, src/lib/server/idempotency.ts): a key runs its create once, a retry gets
// the stored result, a reused key with other data or for another operation is refused, a failed create stores
// nothing, and two requests with one key at the same moment create once.
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { feedback, idempotencyKeys } from "../src/lib/server/db/schema/index.ts";
import { ValidationError } from "../src/lib/server/errors.ts";
import { fingerprint, idempotent, KEY_REUSED, type Tx } from "../src/lib/server/idempotency.ts";
import { createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

/** A create with a visible side effect: one feedback row per run. */
function writer(userId: number, text = "x") {
  let runs = 0;
  const create = async (tx: Tx) => {
    runs += 1;
    const [row] = await tx.insert(feedback).values({ userId, text }).returning({ id: feedback.id });
    return { id: row!.id };
  };
  return { create, runs: () => runs };
}

const rows = async (userId: number) => db.select().from(feedback).where(eq(feedback.userId, userId));

describe("idempotent", () => {
  it("runs the create once per key and answers a retry with the stored result", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    const key = randomUUID();
    const { create, runs } = writer(user.id);
    const first = await idempotent(ctx, { key, operation: "test.add", payload: { text: "a" } }, create);
    const again = await idempotent(ctx, { key, operation: "test.add", payload: { text: "a" } }, create);
    expect(first.replayed).toBe(false);
    expect(again).toEqual({ result: first.result, replayed: true });
    expect(runs()).toBe(1);
    expect(await rows(user.id)).toHaveLength(1);
    const [stored] = await db
      .select()
      .from(idempotencyKeys)
      .where(and(eq(idempotencyKeys.userId, user.id), eq(idempotencyKeys.key, key)));
    expect(stored).toMatchObject({ operation: "test.add", fingerprint: fingerprint({ text: "a" }) });
    expect(stored?.result).toEqual(first.result);
  });

  it("runs every time without a key", async () => {
    const user = await createUser();
    const { create, runs } = writer(user.id);
    for (const key of [undefined, null, ""])
      expect((await idempotent(ctxFor(user), { key, operation: "test.add", payload: {} }, create)).replayed).toBe(
        false,
      );
    expect(runs()).toBe(3);
    expect(await db.select().from(idempotencyKeys)).toHaveLength(0);
  });

  it("refuses the same key with a different payload, and with another operation", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    const key = randomUUID();
    const { create, runs } = writer(user.id);
    await idempotent(ctx, { key, operation: "test.add", payload: { text: "a" } }, create);
    const refused = idempotent(ctx, { key, operation: "test.add", payload: { text: "b" } }, create);
    await expect(refused).rejects.toBeInstanceOf(ValidationError);
    await expect(refused).rejects.toMatchObject({ fields: { key: [KEY_REUSED] } });
    await expect(
      idempotent(ctx, { key, operation: "test.other", payload: { text: "a" } }, create, {
        conflict: { field: "client_id", message: "Gehört woanders hin." },
      }),
    ).rejects.toMatchObject({ fields: { client_id: ["Gehört woanders hin."] } });
    expect(runs()).toBe(1);
  });

  it("lets `changed` decide about a different payload and stores the new fingerprint", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    const key = randomUUID();
    const { create } = writer(user.id, "a");
    const first = await idempotent(ctx, { key, operation: "test.add", payload: { text: "a" } }, create);
    const seen: unknown[] = [];
    const changed = async (stored: { id: number }, tx: Tx) => {
      seen.push(stored);
      await tx.update(feedback).set({ text: "b" }).where(eq(feedback.id, stored.id));
      return stored;
    };
    const retry = await idempotent(ctx, { key, operation: "test.add", payload: { text: "b" } }, create, { changed });
    expect(retry).toEqual({ result: first.result, replayed: true });
    expect(seen).toEqual([first.result]);
    expect((await rows(user.id)).map((row) => row.text)).toEqual(["b"]);
    // The new payload is now the stored one: the same retry again is a plain replay.
    seen.length = 0;
    await idempotent(ctx, { key, operation: "test.add", payload: { text: "b" } }, create, { changed });
    expect(seen).toEqual([]);
  });

  it("stores nothing when the create fails, so the key can be sent again", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    const key = randomUUID();
    const failing = async (tx: Tx) => {
      await tx.insert(feedback).values({ userId: user.id, text: "half" });
      throw ValidationError.of("text", "Zu viele.");
    };
    await expect(idempotent(ctx, { key, operation: "test.add", payload: {} }, failing)).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(await rows(user.id)).toHaveLength(0);
    expect(await db.select().from(idempotencyKeys)).toHaveLength(0);
    const { create } = writer(user.id);
    expect((await idempotent(ctx, { key, operation: "test.add", payload: {} }, create)).replayed).toBe(false);
  });

  it("keeps keys per user", async () => {
    const [one, two] = [await createUser(), await createUser()];
    const key = randomUUID();
    const a = writer(one.id);
    const b = writer(two.id);
    await idempotent(ctxFor(one), { key, operation: "test.add", payload: {} }, a.create);
    const other = await idempotent(ctxFor(two), { key, operation: "test.add", payload: {} }, b.create);
    expect(other.replayed).toBe(false);
    expect(b.runs()).toBe(1);
  });

  it("creates once when two requests with the same key arrive together", async () => {
    const user = await createUser();
    const ctx = ctxFor(user);
    const key = randomUUID();
    const { create, runs } = writer(user.id);
    const slow = async (tx: Tx) => {
      const result = await create(tx);
      await new Promise((resolve) => setTimeout(resolve, 100));
      return result;
    };
    const answers = await Promise.all([
      idempotent(ctx, { key, operation: "test.add", payload: {} }, slow),
      idempotent(ctx, { key, operation: "test.add", payload: {} }, slow),
    ]);
    expect(runs()).toBe(1);
    expect(answers.map((answer) => answer.replayed).sort()).toEqual([false, true]);
    expect(answers[0]!.result).toEqual(answers[1]!.result);
    expect(await rows(user.id)).toHaveLength(1);
  });

  it("fingerprints JSON independent of key order", () => {
    expect(fingerprint({ a: 1, b: [1, { d: 2, c: 3 }] })).toBe(fingerprint({ b: [1, { c: 3, d: 2 }], a: 1 }));
    expect(fingerprint({ a: 1, skip: undefined })).toBe(fingerprint({ a: 1 }));
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 }));
    expect(fingerprint({ a: null })).toHaveLength(64);
  });
});
