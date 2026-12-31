// Is the saved ad still online? Saved, parsed
// listings older than a day are checked at most once a day, three per run. An inconclusive fetch never means
// "offline". Only a changed structured posting on the same listing URL can start a new analysis.
import { and, asc, eq, exists, isNull, lt, ne, or, sql } from "drizzle-orm";
import { getDb } from "../../db/client.ts";
import { jobAnalysis, jobs } from "../../db/schema/index.ts";
import { notify } from "../../live/notify.ts";
import { defineTask } from "../../queue/boss.ts";
import { FetchError, fetchPage, ListingUnavailable } from "./fetching.ts";
import { findJobPosting } from "./parser.ts";
import { limit as fieldLimit } from "../../limits.ts";
import type { Capture } from "./extract.ts";
import { postingChanges } from "./posting-changes.ts";
import { addSnapshot, latestSnapshot } from "./snapshots.ts";
import { enqueueParse, fetchSettings } from "./tasks.ts";
import { normalizeUrl } from "./urls.ts";

/** A line that says exactly this (German or English) means the ad was taken down. */
const CLOSED = new RegExp(
  "^(?:this (?:job|position|vacancy)(?: posting)? (?:is no longer available|has been filled|has expired)|" +
    "(?:diese |die )?(?:stelle|stellenanzeige|position) (?:ist nicht mehr verfügbar|ist nicht mehr verfügbar\\.|" +
    "wurde deaktiviert|ist bereits besetzt|wurde bereits besetzt)|" +
    "no longer accepting applications|es werden keine bewerbungen mehr angenommen)[.!]?$",
  "iu",
);
// Python's str.splitlines boundaries.
// eslint-disable-next-line no-control-regex
const LINE_BREAKS = /\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/;

export const UNCLEAR = "Verfügbarkeit nicht eindeutig erkennbar.";
export const CHECK_FAILED = "Verfügbarkeit konnte nicht geprüft werden.";
const BATCH = 3;
const DAY = 86_400_000;

/** Whether the page text announces that the ad is gone. */
export function announcesClosed(text: string): boolean {
  return text.split(LINE_BREAKS).some((line) => CLOSED.test(line.trim()));
}

/** Checks up to `limit` due listings; returns how many were checked. */
export async function checkListings(limit = BATCH, now = new Date()): Promise<number> {
  const db = getDb();
  const cutoff = new Date(now.getTime() - DAY);
  const due = or(isNull(jobs.listingCheckedAt), lt(jobs.listingCheckedAt, cutoff));
  const parsed = db
    .select({ one: sql`1` })
    .from(jobAnalysis)
    .where(and(eq(jobAnalysis.jobId, jobs.id), eq(jobAnalysis.status, "ready")));
  const candidates = await db
    .select({ id: jobs.id, url: jobs.url, ownerId: jobs.ownerId, unavailableAt: jobs.listingUnavailableAt })
    .from(jobs)
    .where(
      and(
        due,
        isNull(jobs.archivedAt),
        exists(parsed),
        lt(jobs.createdAt, cutoff),
        ne(jobs.url, ""),
        ne(jobs.status, "REJECTED"),
      ),
    )
    // Postgres puts never-checked jobs last, as the old query did.
    .orderBy(asc(jobs.listingCheckedAt), asc(jobs.id))
    .limit(limit);

  let processed = 0;
  for (const job of candidates) {
    // Claimed before the fetch, so two workers cannot check the same listing in one round.
    const claimed = await db
      .update(jobs)
      .set({ listingCheckedAt: now, updatedAt: sql`${jobs.updatedAt}` })
      .where(and(due, eq(jobs.id, job.id), eq(jobs.url, job.url)))
      .returning({ id: jobs.id });
    if (!claimed.length) continue;

    let unavailableAt = job.unavailableAt;
    let error = "";
    let verified: Capture | undefined;
    try {
      const capture = await fetchPage(job.url, fetchSettings.options);
      if (announcesClosed(capture.text)) unavailableAt ??= now;
      else if (findJobPosting(capture.structuredData) && normalizeUrl(capture.sourceUrl) === normalizeUrl(job.url)) {
        unavailableAt = null;
        verified = capture;
      } else error = UNCLEAR;
    } catch (caught) {
      if (caught instanceof ListingUnavailable) unavailableAt ??= now;
      else if (caught instanceof FetchError) error = caught.message.slice(0, 300);
      else {
        console.error(`Availability check failed for job ${job.id}`, caught);
        error = CHECK_FAILED;
      }
    }

    const changed = await db.transaction(async (tx) => {
      // Dropped when the user changed the link or a newer check took over.
      const written = await tx
        .update(jobs)
        .set({ listingUnavailableAt: unavailableAt, listingCheckError: error, updatedAt: sql`${jobs.updatedAt}` })
        .where(
          and(
            eq(jobs.id, job.id),
            eq(jobs.url, job.url),
            eq(jobs.listingCheckedAt, now),
            isNull(jobs.archivedAt),
            ne(jobs.status, "REJECTED"),
          ),
        )
        .returning({ id: jobs.id });
      if (!written.length) return false;
      let stored = false;
      if (verified && JSON.stringify(verified.structuredData).length <= fieldLimit("STRUCTURED_DATA")) {
        const last = await latestSnapshot(tx, job.id);
        if (
          last &&
          last.source === "fetch" &&
          last.capturedAt <= now &&
          normalizeUrl(last.sourceUrl) === normalizeUrl(job.url) &&
          postingChanges(last.structuredData, verified.structuredData).length
        ) {
          stored =
            (await addSnapshot(tx, job.id, {
              source: "fetch",
              sourceUrl: verified.sourceUrl,
              pageTitle: verified.pageTitle,
              rawText: verified.text,
              structuredData: verified.structuredData,
            })) !== null;
        }
      }
      if (stored || (unavailableAt === null) !== (job.unavailableAt === null))
        await notify(tx, { userId: job.ownerId, topic: "job", id: job.id });
      return stored;
    });
    if (changed) await enqueueParse(job.id);
    processed += 1;
  }
  return processed;
}

/** Every minute, three listings (the old worker checked three per pass). */
export const availabilityTask = defineTask<object>({
  name: "jobs-availability",
  cron: "* * * * *",
  retryLimit: 0,
  async handler() {
    await checkListings();
  },
});
