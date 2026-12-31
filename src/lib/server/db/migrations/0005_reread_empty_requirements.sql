-- The AI found no requirements in the description alone; it now reads the whole page for them. Outdated results are
-- read again when their job is opened. Where it already read the whole page, the answer stands.
UPDATE "analysis_results" SET "status" = 'stale', "error" = ''
FROM "job_analysis"
WHERE "job_analysis"."job_id" = "analysis_results"."job_id"
	AND "job_analysis"."description_source" <> 'page-text'
	AND "analysis_results"."kind" = 'requirements'
	AND "analysis_results"."status" IN ('ready', 'failed')
	AND "analysis_results"."model" <> ''
	AND "analysis_results"."data"->'required' = '[]'
	AND "analysis_results"."data"->'optional' = '[]';
