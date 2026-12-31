// The jobs' background work: fetching a
// listing by URL and parsing the latest snapshot. Both are keyed per job; a sweep re-enqueues what a crash or a
// parser version bump left behind.
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { getDb } from "../../db/client.ts";
import { env } from "../../env.ts";
import { jobAnalysis, jobImports, jobs, jobSnapshots } from "../../db/schema/index.ts";
import { notify } from "../../live/notify.ts";
import { defineTask, enqueue } from "../../queue/boss.ts";
import { afterParse } from "../analysis/pipeline.ts";
import { analyzeJob } from "./analyze.ts";
import { PARSER_VERSION } from "./parser.ts";
import { FetchError, fetchPage, type FetchOptions } from "./fetching.ts";
import type { Capture } from "./extract.ts";
import { addSnapshot } from "./snapshots.ts";

const FAILED = "Der Import ist fehlgeschlagen. Bitte erneut versuchen oder den Text einfügen.";
const NOT_STORED = "Der Anzeigentext konnte nicht gespeichert werden. Bitte den Text manuell einfügen.";

/** Tests only: options for the fetch (resolver, address check, port). */
export const fetchSettings: { options: FetchOptions } = { options: e2eFetchOptions() };

/** `E2E_FETCH_PORT` (end-to-end tests): every host is the loopback fixture server, and only that address passes. */
function e2eFetchOptions(): FetchOptions {
  const port = env.e2eFetchPort;
  if (!port) return {};
  return { resolve: async () => ["127.0.0.1"], isAllowed: (address) => address === "127.0.0.1", port };
}

/**
 * Fetches a job's listing once. No automatic retry: a failure stays visible with its reason until the user retries
 * or pastes the text. A newer capture or URL change during the fetch wins; this result is then dropped.
 */
export async function fetchListing(jobId: number): Promise<"complete" | "failed" | "skipped"> {
  const db = getDb();
  const [claimed] = await db
    .update(jobImports)
    .set({ state: "fetching", attempts: sql`${jobImports.attempts} + 1`, error: "" })
    .where(and(eq(jobImports.jobId, jobId), inArray(jobImports.state, ["pending", "fetching"])))
    .returning({ id: jobImports.id });
  if (!claimed) return "skipped";
  const [job] = await db.select({ url: jobs.url }).from(jobs).where(eq(jobs.id, jobId));
  if (!job?.url) return "skipped";

  let capture: Capture | null = null;
  let error = "";
  try {
    capture = await fetchPage(job.url, fetchSettings.options);
  } catch (caught) {
    error = caught instanceof FetchError ? caught.message : FAILED;
    if (!(caught instanceof FetchError)) console.warn(`Import ${jobId} failed`, caught);
  }

  const finish = (capture: Capture | null, error: string) =>
    db.transaction(async (tx) => {
      // Same lock order as saving: the job row first.
      const [current] = await tx
        .select({ url: jobs.url, ownerId: jobs.ownerId })
        .from(jobs)
        .where(eq(jobs.id, jobId))
        .for("update");
      const [task] = await tx.select().from(jobImports).where(eq(jobImports.jobId, jobId)).for("update");
      if (!current || !task || task.state !== "fetching" || current.url !== job.url) return "skipped" as const;
      let stored = false;
      if (capture)
        stored =
          (await addSnapshot(tx, jobId, {
            source: "fetch",
            sourceUrl: capture.sourceUrl,
            pageTitle: capture.pageTitle,
            rawText: capture.text,
            structuredData: capture.structuredData,
          })) !== null;
      await tx
        .update(jobImports)
        .set({ state: error ? "failed" : "complete", error })
        .where(eq(jobImports.id, task.id));
      await notify(tx, { userId: current.ownerId, topic: "job", id: jobId });
      return stored ? ("parse" as const) : error ? ("failed" as const) : ("complete" as const);
    });

  let outcome: "parse" | "complete" | "failed" | "skipped";
  try {
    outcome = await finish(capture, error);
  } catch (caught) {
    console.warn(`Import ${jobId} could not store its capture`, caught);
    outcome = await finish(null, NOT_STORED);
  }
  if (outcome === "parse") {
    await enqueueParse(jobId);
    return "complete";
  }
  return outcome;
}

export const fetchTask = defineTask<{ jobId: number }>({
  name: "jobs-fetch",
  retryLimit: 0,
  async handler({ jobId }) {
    await fetchListing(jobId);
  },
});

export const parseTask = defineTask<{ jobId: number }>({
  name: "jobs-parse",
  retryLimit: 2,
  async handler({ jobId }) {
    // A written analysis continues with the AI extraction and the other results (features/analysis/pipeline.ts).
    if (await analyzeJob(getDb(), jobId)) await afterParse(jobId);
  },
});

export function enqueueFetch(jobId: number) {
  return enqueue(fetchTask, { jobId }, { key: `fetch:${jobId}` });
}

export function enqueueParse(jobId: number) {
  return enqueue(parseTask, { jobId }, { key: `parse:${jobId}` });
}

/**
 * Every 5 minutes: imports still pending (the enqueue after saving was lost) or claimed by a worker that died, and
 * jobs whose latest snapshot has no current analysis (also after a PARSER_VERSION bump).
 */
export async function sweep(): Promise<{ fetch: number; parse: number }> {
  const db = getDb();
  const stale = sql`now() - interval '5 minutes'`;
  // Not for archived jobs: archiving cancelled their fetch and parse (jobs/header.ts archiveJob).
  const imports = await db
    .select({ jobId: jobImports.jobId })
    .from(jobImports)
    .innerJoin(jobs, eq(jobs.id, jobImports.jobId))
    .where(
      and(
        isNull(jobs.archivedAt),
        or(
          and(eq(jobImports.state, "pending"), lt(jobImports.updatedAt, stale)),
          and(eq(jobImports.state, "fetching"), lt(jobImports.updatedAt, stale)),
        ),
      ),
    );
  for (const { jobId } of imports) await enqueueFetch(jobId);

  const latest = db
    .selectDistinctOn([jobSnapshots.jobId], { jobId: jobSnapshots.jobId, snapshotId: jobSnapshots.id })
    .from(jobSnapshots)
    .orderBy(jobSnapshots.jobId, sql`${jobSnapshots.capturedAt} desc`, sql`${jobSnapshots.id} desc`)
    .as("latest");
  const parses = await db
    .select({ jobId: latest.jobId })
    .from(latest)
    .innerJoin(jobs, eq(jobs.id, latest.jobId))
    .leftJoin(jobAnalysis, eq(jobAnalysis.jobId, latest.jobId))
    .where(
      and(
        isNull(jobs.archivedAt),
        or(
          sql`${jobAnalysis.jobId} is null`,
          and(eq(jobAnalysis.status, "pending"), lt(jobAnalysis.updatedAt, stale)),
          and(
            sql`${jobAnalysis.status} <> 'pending'`,
            sql`${jobAnalysis.inputFingerprint} <> (${`v${PARSER_VERSION}:`} || ${latest.snapshotId}::text)`,
          ),
        ),
      ),
    );
  for (const { jobId } of parses) await enqueueParse(jobId);
  return { fetch: imports.length, parse: parses.length };
}

export const sweepTask = defineTask<object>({
  name: "jobs-sweep",
  cron: "*/5 * * * *",
  retryLimit: 0,
  async handler() {
    await sweep();
  },
});
