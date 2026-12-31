// Rows read as JSON (`to_jsonb(t)`, `jsonb_agg(to_jsonb(t))`), so one statement can bring a page's rows of several
// tables (brief §13). Turned back into the table's select type, as Drizzle would read them one table at a time.
import { getTableColumns, is, type Table } from "drizzle-orm";
import { PgJson, PgJsonb, PgNumeric, PgTimestamp } from "drizzle-orm/pg-core";

/** A row of `table` from its `to_jsonb`; null stays null. */
export function fromJson<T extends Table>(table: T, json: unknown): T["$inferSelect"] | null {
  if (json === null || json === undefined) return null;
  const source = json as Record<string, unknown>;
  const row: Record<string, unknown> = {};
  for (const [key, column] of Object.entries(getTableColumns(table))) {
    const value = source[column.name];
    if (value === null || value === undefined) row[key] = null;
    // JSON values are already parsed: a jsonb string must not be parsed again.
    else if (is(column, PgJsonb) || is(column, PgJson)) row[key] = value;
    else if (is(column, PgTimestamp)) row[key] = new Date(value as string);
    // As Postgres writes it as text: with the column's scale ("50000.00").
    else if (is(column, PgNumeric))
      row[key] = column.scale === undefined ? String(value) : Number(value).toFixed(column.scale);
    else row[key] = column.mapFromDriverValue(value);
  }
  return row as T["$inferSelect"];
}

/** Rows of `table` from a `jsonb_agg` (null: none). */
export function listFromJson<T extends Table>(table: T, json: unknown): T["$inferSelect"][] {
  return Array.isArray(json) ? json.map((item) => fromJson(table, item)!) : [];
}
