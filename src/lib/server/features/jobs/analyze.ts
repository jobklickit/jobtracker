// Parsing a job's latest snapshot into its analysis.
// Idempotent: the fingerprint names the parser version and the
// snapshot it was built from.
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { notify } from "../../live/notify.ts";
import { analysisResults, jobAnalysis, jobs } from "../../db/schema/index.ts";
import { syncSuggestions } from "../planner/suggestions.ts";
import { enqueueJobGeocode } from "./geo.ts";
import { aiRequirementsFingerprint, publisherFingerprint } from "../analysis/requirements.ts";
import { bounded, parse, PARSER_VERSION, type Parsed } from "./parser.ts";
import { latestSnapshot } from "./snapshots.ts";

/** What a current analysis of `snapshotId` carries as its input fingerprint. */
export function parseFingerprint(snapshotId: number): string {
  return `v${PARSER_VERSION}:${snapshotId}`;
}

const FILLED = ["title", "company", "location"] as const;

/** Parses the latest snapshot unless its analysis is current. Returns whether anything was written. */
export async function analyzeJob(db: Db, jobId: number, { force = false } = {}): Promise<boolean> {
  const snapshot = await latestSnapshot(db, jobId);
  if (!snapshot) return false;
  const fingerprint = parseFingerprint(snapshot.id);

  let parsed: Parsed | null = null;
  let error = "";
  try {
    parsed = bounded(parse(snapshot.pageTitle, snapshot.rawText, snapshot.structuredData));
  } catch (caught) {
    // A bad page must not stop the queue; recorded so it is not retried on every sweep.
    error = String(caught).slice(0, 300);
  }

  // The parse filled in a company or location: the worker looks it up on the map once this commits (geo.ts).
  let moved = false;
  const wrote = await db.transaction(async (tx) => {
    const [job] = await tx.select().from(jobs).where(eq(jobs.id, jobId)).for("update");
    if (!job) return false;
    const [previous] = await tx.select().from(jobAnalysis).where(eq(jobAnalysis.jobId, jobId));
    if (!force && previous?.inputFingerprint === fingerprint && previous.status !== "pending") return false;
    // A newer capture arrived since this pass read the snapshot: that capture's own parse writes.
    const current = await latestSnapshot(tx, jobId);
    if (current?.id !== snapshot.id) return false;

    if (!parsed) {
      // A failed parse keeps the last good fields.
      await tx
        .insert(jobAnalysis)
        .values({ jobId, snapshotId: snapshot.id, status: "failed", error, inputFingerprint: fingerprint })
        .onConflictDoUpdate({
          target: jobAnalysis.jobId,
          set: { snapshotId: snapshot.id, status: "failed", error, inputFingerprint: fingerprint },
        });
      await notify(tx, { userId: job.ownerId, topic: "job", id: jobId });
      return true;
    }

    const fields = {
      snapshotId: snapshot.id,
      status: "ready" as const,
      error: "",
      inputFingerprint: fingerprint,
      title: parsed.title,
      company: parsed.company,
      location: parsed.location,
      description: parsed.description,
      employmentType: parsed.employmentType,
      remoteType: parsed.remoteType,
      salaryMin: parsed.salaryMin === null ? null : String(parsed.salaryMin),
      salaryMax: parsed.salaryMax === null ? null : String(parsed.salaryMax),
      salaryCurrency: parsed.salaryCurrency,
      source: parsed.source,
      descriptionSource: parsed.descriptionSource,
      datePosted: parsed.datePosted,
      validThrough: parsed.validThrough,
      contractTerm: parsed.contractTerm,
      llmModel: "",
    };
    // The same capture keeps what the AI read from it: a reparse without
    // structured data does not fall back to the page text and the page-title guess (features/analysis/extract.ts).
    if (previous?.snapshotId === snapshot.id && fields.descriptionSource === "page-text") {
      if (previous.description && previous.descriptionSource !== "page-text") {
        fields.description = previous.description;
        fields.descriptionSource = previous.descriptionSource || "llm";
      }
      if (fields.source === "page-title" && previous.source === "llm") {
        for (const key of ["title", "company", "location", "employmentType", "remoteType"] as const)
          if (previous[key]) fields[key] = previous[key];
        fields.source = "llm";
      }
    }
    if (previous?.snapshotId === snapshot.id && fields.source === "llm") fields.llmModel = previous.llmModel;
    await tx
      .insert(jobAnalysis)
      .values({ jobId, ...fields })
      .onConflictDoUpdate({ target: jobAnalysis.jobId, set: fields });

    // Only fields that are blank or still hold the previous analysis's value: user edits are never overwritten.
    const fill: Partial<Record<(typeof FILLED)[number], string>> = {};
    for (const key of FILLED) {
      const value = fields[key];
      const untouched = !job[key] || (previous !== undefined && job[key] === previous[key]);
      if (value && untouched && job[key] !== value) fill[key] = value;
    }
    // Background results never touch updated_at ("the user changed the job").
    if (Object.keys(fill).length) {
      await tx
        .update(jobs)
        .set({ ...fill, updatedAt: sql`${jobs.updatedAt}` })
        .where(eq(jobs.id, jobId));
      // A saved job brings its suggested steps up to date.
      await syncSuggestions(tx, jobId);
    }
    moved = fill.company !== undefined || fill.location !== undefined;

    if (parsed.requirements) await storePublisherRequirements(tx, jobId, parsed.requirements, fields.description);
    await notify(tx, { userId: job.ownerId, topic: "job", id: jobId });
    return true;
  });
  if (moved) await enqueueJobGeocode(jobId);
  return wrote;
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Requirements the publisher listed (JSON-LD skills, qualifications, experience). Requirements the AI read for the
 * same ad text (features/analysis/extract.ts, `model` set) are kept.
 */
async function storePublisherRequirements(
  tx: Tx,
  jobId: number,
  requirements: NonNullable<Parsed["requirements"]>,
  description: string,
): Promise<void> {
  const [existing] = await tx
    .select({
      model: analysisResults.model,
      status: analysisResults.status,
      inputFingerprint: analysisResults.inputFingerprint,
    })
    .from(analysisResults)
    .where(and(eq(analysisResults.jobId, jobId), eq(analysisResults.kind, "requirements")));
  if (existing?.model && existing.inputFingerprint === aiRequirementsFingerprint(description)) return;
  const values = {
    status: "ready" as const,
    error: "",
    inputFingerprint: publisherFingerprint(description),
    data: requirements,
    model: "",
    readyAt: new Date(),
  };
  await tx
    .insert(analysisResults)
    .values({ jobId, kind: "requirements", ...values })
    .onConflictDoUpdate({ target: [analysisResults.jobId, analysisResults.kind], set: values });
}
