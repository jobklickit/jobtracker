// Captured source material: immutable rows, at most SNAPSHOTS_PER_JOB per job.
import { createHash } from "node:crypto";
import { normalizedText } from "../../../ui/text-changes.ts";
import { and, count, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { jobAnalysis, jobSnapshots, SOURCES } from "../../db/schema/index.ts";
import { limit } from "../../limits.ts";

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type Source = (typeof SOURCES)[number];

export interface SnapshotInput {
  source: Source;
  sourceUrl: string;
  pageTitle: string;
  rawText: string;
  structuredData: unknown;
  capturedAt?: Date;
}

/** JSON with sorted keys: jsonb does not keep key order, so equality compares this. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_, inner: unknown) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : inner,
  );
}

export function captureHash(text: string, structuredData: unknown) {
  return createHash("sha256")
    .update(normalizedText(text))
    .update("\0")
    .update(stableJson(structuredData ?? null))
    .digest("hex");
}

// Postgres text and jsonb cannot hold NUL; the old app failed the save with a message, this drops the character.
const noNul = (value: string) => value.replaceAll("\0", "");

/**
 * Saves a capture within the limits: long text is cut and oversized JSON-LD dropped rather than refusing the save.
 * Null for a repeat of the latest capture or once the job has SNAPSHOTS_PER_JOB. Marks the analysis as pending.
 * The caller holds the job's row lock.
 */
export async function addSnapshot(tx: Tx, jobId: number, input: SnapshotInput): Promise<number | null> {
  const rawText = Array.from(noNul(input.rawText)).slice(0, limit("CAPTURE_TEXT")).join("");
  let structuredData = input.structuredData ?? null;
  if (structuredData !== null) {
    const json = JSON.stringify(structuredData);
    if (json.length > limit("STRUCTURED_DATA") || json.includes("\\u0000")) structuredData = null;
  }
  const [latest] = await tx
    .select({ rawText: jobSnapshots.rawText, structuredData: jobSnapshots.structuredData })
    .from(jobSnapshots)
    .where(eq(jobSnapshots.jobId, jobId))
    .orderBy(desc(jobSnapshots.capturedAt), desc(jobSnapshots.id))
    .limit(1);
  if (latest && captureHash(latest.rawText, latest.structuredData) === captureHash(rawText, structuredData))
    return null;
  const [{ total } = { total: 0 }] = await tx
    .select({ total: count() })
    .from(jobSnapshots)
    .where(eq(jobSnapshots.jobId, jobId));
  if (total >= limit("SNAPSHOTS_PER_JOB")) return null;
  const [snapshot] = await tx
    .insert(jobSnapshots)
    .values({
      jobId,
      source: input.source,
      sourceUrl: noNul(input.sourceUrl).slice(0, 2000),
      pageTitle: Array.from(noNul(input.pageTitle)).slice(0, 500).join(""),
      rawText,
      structuredData,
      ...(input.capturedAt ? { capturedAt: input.capturedAt } : {}),
    })
    .returning({ id: jobSnapshots.id });
  await markParsePending(tx, jobId);
  return snapshot!.id;
}

/** The job counts as processing until its latest snapshot is parsed. */
export async function markParsePending(tx: Tx | Db, jobId: number): Promise<void> {
  await tx
    .insert(jobAnalysis)
    .values({ jobId, status: "pending" })
    .onConflictDoUpdate({ target: jobAnalysis.jobId, set: { status: "pending", updatedAt: sql`now()` } });
}

/** The latest snapshot of a job. */
export async function latestSnapshot(db: Tx | Db, jobId: number) {
  const [snapshot] = await db
    .select()
    .from(jobSnapshots)
    .where(and(eq(jobSnapshots.jobId, jobId)))
    .orderBy(desc(jobSnapshots.capturedAt), desc(jobSnapshots.id))
    .limit(1);
  return snapshot ?? null;
}
