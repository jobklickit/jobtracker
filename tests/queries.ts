// Records the SQL statements a piece of code sends (brief §13: at most 10 per page load, none inside loops). Every
// statement of the app's pool goes through `pg.Client#query`, so wrapping it once sees drizzle's queries, raw
// `execute`s, transactions' BEGIN/COMMIT and better-auth's lookups alike.
import pg from "pg";

let recording: string[] | null = null;

const original = pg.Client.prototype.query;
pg.Client.prototype.query = function query(this: pg.Client, ...args: unknown[]) {
  if (recording) {
    const first = args[0] as string | { text?: string } | undefined;
    recording.push(typeof first === "string" ? first : (first?.text ?? ""));
  }
  return (original as (...rest: unknown[]) => unknown).apply(this, args);
} as typeof original;

/** Runs `work` and returns its result with every statement it sent, in order. Not reentrant. */
export async function recordQueries<T>(work: () => Promise<T>): Promise<{ result: T; queries: string[] }> {
  if (recording) throw new Error("recordQueries is already recording");
  const queries: string[] = [];
  recording = queries;
  try {
    return { result: await work(), queries };
  } finally {
    recording = null;
  }
}
