import { sql, type SQL } from "drizzle-orm";
import { bigint, check, timestamp } from "drizzle-orm/pg-core";

/** `bigint` identity primary key. */
export const id = () => bigint("id", { mode: "number" }).primaryKey().generatedByDefaultAsIdentity();

/** A `bigint` foreign key column (the reference is added by the caller). */
export const ref = (name: string) => bigint(name, { mode: "number" });

export const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

/** Set on every write by the command that writes; the database default only covers inserts. */
export const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const at = (name: string) => timestamp(name, { withTimezone: true });

/** Check constraint: `column` is one of `values`. */
export function oneOf(name: string, column: SQL | { name: string }, values: readonly string[]) {
  const list = sql.raw(values.map((value) => `'${value.replaceAll("'", "''")}'`).join(", "));
  return check(name, sql`${column} in (${list})`);
}

/** Check constraint: `column` is null or between `min` and `max`. */
export function between(name: string, column: { name: string }, min: number, max: number) {
  return check(name, sql`${column} between ${sql.raw(String(min))} and ${sql.raw(String(max))}`);
}
