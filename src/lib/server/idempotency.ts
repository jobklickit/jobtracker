// Creates that are safe to retry (brief rule 9). A client that must not create something twice (a note, later an AI
// document request or an interview item) sends a fresh UUID with the create and the same UUID again when it retries,
// for example because the answer was lost. The first request runs the create and stores what it returned under
// (user, key); a retry gets that stored result back with `replayed: true` instead of creating again. One table,
// `idempotency_keys`, for every feature; this replaces the old per-feature schemes (`Note.client_id`, document
// request receipts, interview-item matching).
//
//   const { result, replayed } = await idempotent(
//     ctx,
//     { key: input.key, operation: "notes.add", payload: { job, text } },
//     async (tx) => ({ id: await insertNote(tx, …) }),
//   );
//
// Rules:
// - `key` is a UUID chosen by the client. Without a key (MCP, the public API, tests) the create simply runs, in a
//   transaction like the keyed one.
// - `operation` names the create ("notes.add"). A key is the user's: it belongs to one operation, and using it for
//   another one is refused.
// - `payload` is what makes two requests "the same": the fields that decide what gets created, without the key. It
//   is stored as a SHA-256 fingerprint. A retry with the same key but a different payload is refused, unless the
//   operation passes `changed`, which receives the stored result and returns the new one (notes use it to apply the
//   newer draft to the note the first request created, like the old client's "replay, then PATCH").
// - The result must survive JSON (`jsonb`): store ids and re-read the rows rather than whole rows with dates.
// - Everything runs in one transaction. A create that throws (a limit, a validation error) stores nothing, so the
//   same key can be sent again once the problem is fixed. Two requests with the same key at the same moment are
//   serialised by the primary key: the second waits for the first to commit and then replays its result.
// - Keys are kept for IDEMPOTENCY_KEEP_DAYS; a schedule deletes older rows (a client never retries after days).
import { createHash } from "node:crypto";
import { and, eq, lt } from "drizzle-orm";
import type { Ctx } from "./context.ts";
import type { Db } from "./db/client.ts";
import { idempotencyKeys } from "./db/schema/index.ts";
import { ValidationError } from "./errors.ts";

/** A transaction handle: what `create` and `changed` run their writes on. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** The key was already used for another operation, or for the same one with other data. */
export const KEY_REUSED = "Diese Anfrage wurde schon mit anderen Angaben gesendet.";

export interface IdempotentRequest {
  /** The client's UUID for this create; empty or missing: no retry protection. */
  key?: string | null;
  /** What is being created, e.g. "notes.add" (at most 40 characters). */
  operation: string;
  /** The data that decides what gets created (JSON); compared by fingerprint on a retry. */
  payload: unknown;
}

export interface IdempotentOptions<T> {
  /**
   * A retry with the same key and operation but a different payload. Gets the stored result and returns the result
   * to store and answer with (still `replayed: true`). Without it such a retry is refused with `conflict`.
   */
  changed?: (stored: T, tx: Tx) => Promise<T>;
  /** Field and message of the refusal (default `key`, KEY_REUSED). */
  conflict?: { field?: string; message?: string };
}

export interface Idempotent<T> {
  result: T;
  /** True when the result is the one an earlier request with this key stored. */
  replayed: boolean;
}

/** SHA-256 (hex, 64 characters) of `value` as JSON with sorted object keys, so key order never matters. */
export function fingerprint(value: unknown): string {
  const stable = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(stable);
    if (item && typeof item === "object" && !(item instanceof Date))
      return Object.fromEntries(
        Object.entries(item)
          .filter(([, entry]) => entry !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([name, entry]) => [name, stable(entry)]),
      );
    return item;
  };
  return createHash("sha256")
    .update(JSON.stringify(stable(value)) ?? "null")
    .digest("hex");
}

/**
 * Runs `create` once per (user, key): see the module comment. `create` gets the transaction to write on; its result
 * is stored as JSON and answered again to every retry.
 */
export async function idempotent<T>(
  ctx: Ctx,
  request: IdempotentRequest,
  create: (tx: Tx) => Promise<T>,
  options: IdempotentOptions<T> = {},
): Promise<Idempotent<T>> {
  const key = request.key || null;
  return ctx.db.transaction(async (tx) => {
    if (!key) return { result: await create(tx), replayed: false };
    const print = fingerprint(request.payload);
    // The first request inserts the key; a concurrent one with the same key waits here until that one commits
    // (then it finds the row) or rolls back (then it inserts and creates itself).
    const inserted = await tx
      .insert(idempotencyKeys)
      .values({ userId: ctx.user.id, key, operation: request.operation, fingerprint: print })
      .onConflictDoNothing()
      .returning({ key: idempotencyKeys.key });
    const where = and(eq(idempotencyKeys.userId, ctx.user.id), eq(idempotencyKeys.key, key));
    if (inserted.length) {
      const result = await create(tx);
      await tx
        .update(idempotencyKeys)
        .set({ result: result ?? null })
        .where(where);
      return { result, replayed: false };
    }
    const [stored] = await tx.select().from(idempotencyKeys).where(where).for("update");
    const refuse = () => ValidationError.of(options.conflict?.field ?? "key", options.conflict?.message ?? KEY_REUSED);
    if (!stored || stored.operation !== request.operation) throw refuse();
    if (stored.fingerprint === print) return { result: stored.result as T, replayed: true };
    if (!options.changed) throw refuse();
    const result = await options.changed(stored.result as T, tx);
    await tx
      .update(idempotencyKeys)
      .set({ fingerprint: print, result: result ?? null })
      .where(where);
    return { result, replayed: true };
  });
}

/** How long a key can still be replayed; the cleanup schedule deletes older ones. */
export const IDEMPOTENCY_KEEP_DAYS = 7;

/** Deletes keys older than IDEMPOTENCY_KEEP_DAYS before `now`; returns how many. */
export async function deleteOldIdempotencyKeys(db: Db, now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - IDEMPOTENCY_KEEP_DAYS * 86_400_000);
  const gone = await db
    .delete(idempotencyKeys)
    .where(lt(idempotencyKeys.createdAt, before))
    .returning({ key: idempotencyKeys.key });
  return gone.length;
}
