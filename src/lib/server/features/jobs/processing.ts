// "Processing": the job's listing is still being fetched or parsed, or an AI result the
// user asked for is still being built. Independent of the application status. Pages show it; the
// worker's live update re-runs their load when it ends.
import { sql, type SQL } from "drizzle-orm";
import { analysisResults, jobAnalysis, jobImports, jobs } from "../../db/schema/index.ts";

/** A boolean SQL expression for the current row of `jobs`; no query per row. */
export function isProcessing(): SQL<boolean> {
  return sql<boolean>`(
    exists (select 1 from ${jobImports} where ${jobImports.jobId} = ${jobs.id} and ${jobImports.state} in ('pending', 'fetching'))
    or exists (select 1 from ${jobAnalysis} where ${jobAnalysis.jobId} = ${jobs.id} and ${jobAnalysis.status} = 'pending')
    or exists (select 1 from ${analysisResults} where ${analysisResults.jobId} = ${jobs.id} and ${analysisResults.status} = 'pending')
  )`;
}
