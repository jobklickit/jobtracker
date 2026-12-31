// A page's sections each read what they need (brief rule 6), so a page load asks the same question more than once:
// the AI status, the profile, the job's own row. A request's read cache sends each identical read once. Only plain
// SELECTs are kept, by statement and parameters; any other statement (a write, a transaction) empties the cache
// first, so a read after a write sees it. Callers get copies, never a shared row. For page loads only
// (http/signed-in.ts `signedInLoad`); commands, tasks and tests use the plain handle.
import { createTableRelationsHelpers, extractTablesRelationalConfig } from "drizzle-orm";
import { NodePgDatabase, NodePgDriver } from "drizzle-orm/node-postgres";
import { PgDialect } from "drizzle-orm/pg-core";
import type pg from "pg";
import { getPool, type Db } from "./client.ts";
import * as schema from "./schema/index.ts";

const READ = /^\s*select\s/i;
/** Reads that lock or change sequences, locks or settings: sent, and the cache emptied, like a write. */
const NOT_PLAIN =
  /\bfor\s+(update|share|no\s+key\s+update|key\s+share)\b|nextval|setval|pg_advisory|pg_notify|set_config/i;

type Config = { text: string; rowMode?: string };

/** Values derived from reads (e.g. a page's rows of several tables), forgotten with the cache. */
const memos = new WeakMap<object, Map<string, unknown>>();

/** Keeps `value` for the rest of the request; a no-op on a handle without read cache (commands, transactions). */
export function remember(db: object, key: string, value: unknown): void {
  memos.get(db)?.set(key, value);
}

/** What `remember` kept for `key`, until the next write. */
export function recall<T>(db: object, key: string): T | undefined {
  return memos.get(db)?.get(key) as T | undefined;
}

/** What `drizzle(client, {schema, casing})` derives from the schema, derived once instead of on every request. */
let shared: { dialect: PgDialect; schema: ConstructorParameters<typeof NodePgDatabase>[2] } | undefined;

function handle(client: pg.Pool): Db {
  if (!shared) {
    const tables = extractTablesRelationalConfig(schema, createTableRelationsHelpers);
    shared = {
      dialect: new PgDialect({ casing: "snake_case" }),
      schema: { fullSchema: schema, schema: tables.tables, tableNamesMap: tables.tableNamesMap },
    };
  }
  const session = new NodePgDriver(client, shared.dialect).createSession(shared.schema);
  // `drizzle()` adds `$client`; nothing here reads it, but the handle keeps the same shape.
  return Object.assign(new NodePgDatabase(shared.dialect, session, shared.schema), {
    $client: client,
  }) as unknown as Db;
}

/** A database handle whose identical plain reads are sent once for its lifetime (one request). */
export function cachedDb(): Db {
  const pool = getPool();
  const cache = new Map<string, Promise<pg.QueryResult>>();
  const memo = new Map<string, unknown>();
  const forget = () => {
    cache.clear();
    memo.clear();
  };
  // Drizzle sends single statements through `query` and opens a transaction with `connect` (only for a pg.Pool,
  // hence the prototype); a transaction may write, so it empties the cache when it starts and when it ends.
  const client: pg.Pool = Object.create(pool);
  client.connect = (async () => {
    forget();
    const connection = await pool.connect();
    const release = connection.release;
    connection.release = (error?: Error | boolean) => {
      forget();
      return release.call(connection, error);
    };
    return connection;
  }) as pg.Pool["connect"];
  client.query = ((config: Config, values?: unknown[]) => {
    const text = typeof config === "string" ? config : config.text;
    if (!READ.test(text) || NOT_PLAIN.test(text)) {
      forget();
      return pool.query(config as never, values as never);
    }
    const key = JSON.stringify([text, typeof config === "string" ? "" : (config.rowMode ?? ""), values ?? []]);
    let pending = cache.get(key);
    if (!pending) {
      pending = pool.query(config as never, values as never) as unknown as Promise<pg.QueryResult>;
      cache.set(key, pending);
      pending.catch(() => cache.delete(key));
    }
    return pending.then((result) => ({ ...result, rows: structuredClone(result.rows) }));
  }) as pg.Pool["query"];
  const db = handle(client);
  memos.set(db, memo);
  return db;
}
