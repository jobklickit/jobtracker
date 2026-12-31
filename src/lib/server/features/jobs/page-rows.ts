// The job page's rows in one statement (brief §13: at most 10 queries a page load). Each section of the page (header
// and listing, Passung, digest and company, Notizen, Aufgaben, Unterlagen, Gespräch) reads the job's and its owner's
// rows from here instead of asking for them itself; in a page load the statement runs once (db/read-cache.ts), and the
// visit check that may start an Abgleich reads the same rows. The rows are as each section used to select them: the
// same filters and orders, so every section shows what it showed before.
import { sql } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { fromJson, listFromJson } from "../../db/json-rows.ts";
import { recall, remember } from "../../db/read-cache.ts";
import {
  analysisResults,
  contacts,
  coverLetters,
  coverLetterVersions,
  educations,
  experiences,
  interviewItems,
  interviewRounds,
  jobActions,
  jobAnalysis,
  jobImports,
  jobs,
  jobSnapshots,
  letterTemplates,
  notes,
  profiles,
  tailoredCvs,
  type ResultKind,
} from "../../db/schema/index.ts";
import { isProcessing } from "./processing.ts";

type Row<T extends { $inferSelect: unknown }> = T["$inferSelect"];

export interface JobPageRows {
  job: Row<typeof jobs>;
  /** Fetched or parsed right now, or an AI result is being built (jobs/processing.ts). */
  processing: boolean;
  analysis: Row<typeof jobAnalysis> | null;
  /** Newest capture first. */
  snapshots: Row<typeof jobSnapshots>[];
  import: Row<typeof jobImports> | null;
  /** In the order they were added. */
  contacts: Row<typeof contacts>[];
  /** The AI results by kind. */
  results: Partial<Record<ResultKind, Row<typeof analysisResults>>>;
  /** The owner's tasks of the job in the planner's order: date (undated last), time (none last), oldest first. */
  tasks: Row<typeof jobActions>[];
  /** The Notizen card's notes: the user's own with text, pinned first, then newest. */
  notes: Row<typeof notes>[];
  /** The documents in creation order, their versions newest first. */
  letters: Row<typeof coverLetters>[];
  /** The documents whose text is blank (Postgres' `\s`, as the planner always asked). */
  blankLetters: number[];
  versions: Row<typeof coverLetterVersions>[];
  tailoredCv: Row<typeof tailoredCvs> | null;
  /** In position order. */
  rounds: Row<typeof interviewRounds>[];
  /** Oldest first. */
  items: Row<typeof interviewItems>[];
  /** The tags of the owner's other jobs, newest job first, each job's in its order (jobs/page.ts knownTags). */
  otherTags: string[];
  /** The owner: the profile (null before it was created) with its entries in the profile's orders. */
  profile: Row<typeof profiles> | null;
  /** Newest start first. */
  experiences: Row<typeof experiences>[];
  /** By end (open first), then start, newest first. */
  educations: Row<typeof educations>[];
  user: { firstName: string; lastName: string };
  /** Newest first. */
  templates: Row<typeof letterTemplates>[];
}

/** A list of `alias`'s rows as one jsonb array ('[]' for none). */
const list = (alias: string, order: string) =>
  sql.raw(`coalesce(jsonb_agg(to_jsonb(${alias}) order by ${order}), '[]')`);

/**
 * The page's rows of the user's job `jobId`; null for a missing or foreign job. Within a page load the rows are read
 * once and kept until the load writes something.
 */
export async function jobPageRows(ctx: Ctx, jobId: number): Promise<JobPageRows | null> {
  const key = `job-page:${jobId}`;
  const kept = recall<Promise<JobPageRows | null>>(ctx.db, key);
  if (kept) return kept;
  const rows = readRows(ctx, jobId);
  remember(ctx.db, key, rows);
  return rows;
}

async function readRows(ctx: Ctx, jobId: number): Promise<JobPageRows | null> {
  const owner = ctx.user.id;
  const { rows } = await ctx.db.execute<Record<string, unknown>>(sql`
    select
      to_jsonb(${jobs}) as job,
      ${isProcessing()} as processing,
      (select to_jsonb(a) from ${jobAnalysis} a where a.job_id = ${jobs.id}) as analysis,
      (select ${list("s", "s.captured_at desc, s.id desc")} from ${jobSnapshots} s where s.job_id = ${jobs.id}) as snapshots,
      (select to_jsonb(i) from ${jobImports} i where i.job_id = ${jobs.id}) as import,
      (select ${list("c", "c.id")} from ${contacts} c where c.job_id = ${jobs.id}) as contacts,
      (select ${list("r", "r.kind")} from ${analysisResults} r where r.job_id = ${jobs.id}) as results,
      (select ${list("t", "t.due_date asc nulls last, t.due_time asc nulls last, t.id")} from ${jobActions} t
        where t.job_id = ${jobs.id} and t.owner_id = ${owner}) as tasks,
      (select ${list("n", "n.pinned desc, n.created_at desc, n.id desc")} from ${notes} n
        where n.owner_id = ${owner} and n.job_id = ${jobs.id} and n.source = 'user' and n.text ~ '\\S') as notes,
      (select ${list("l", "l.id")} from ${coverLetters} l where l.job_id = ${jobs.id}) as letters,
      (select coalesce(jsonb_agg(l.id), '[]') from ${coverLetters} l where l.job_id = ${jobs.id} and l.text ~ '^\\s*$')
        as blank_letters,
      (select ${list("v", "v.created_at desc, v.id desc")} from ${coverLetterVersions} v
        join ${coverLetters} l on l.id = v.letter_id where l.job_id = ${jobs.id}) as versions,
      (select to_jsonb(cv) from ${tailoredCvs} cv where cv.job_id = ${jobs.id}) as tailored_cv,
      (select ${list("ro", "ro.position, ro.id")} from ${interviewRounds} ro where ro.job_id = ${jobs.id}) as rounds,
      (select ${list("it", "it.created_at, it.id")} from ${interviewItems} it where it.job_id = ${jobs.id}) as items,
      (select coalesce(jsonb_agg(item.tag order by other.created_at desc, other.id desc, item.position), '[]')
        from ${jobs} other, jsonb_array_elements_text(other.tags) with ordinality as item(tag, position)
        where other.owner_id = ${owner} and other.id <> ${jobs.id} and jsonb_typeof(other.tags) = 'array') as other_tags,
      to_jsonb(p) as profile,
      (select ${list("e", "e.start desc, e.id")} from ${experiences} e where e.profile_id = p.id) as experiences,
      (select ${list("ed", 'ed."end" desc nulls first, ed.start desc nulls last, ed.id')} from ${educations} ed
        where ed.profile_id = p.id) as educations,
      (select jsonb_build_object('first_name', u.first_name, 'last_name', u.last_name) from users u
        where u.id = ${owner}) as "user",
      (select ${list("lt", "lt.created_at desc, lt.id desc")} from ${letterTemplates} lt where lt.owner_id = ${owner})
        as templates
    from ${jobs}
      left join ${profiles} p on p.user_id = ${owner}
    where ${jobs.id} = ${jobId} and ${jobs.ownerId} = ${owner}`);
  const [row] = rows;
  if (!row) return null;
  const user = row.user as { first_name: string; last_name: string } | null;
  return {
    job: fromJson(jobs, row.job)!,
    processing: Boolean(row.processing),
    analysis: fromJson(jobAnalysis, row.analysis),
    snapshots: listFromJson(jobSnapshots, row.snapshots),
    import: fromJson(jobImports, row.import),
    contacts: listFromJson(contacts, row.contacts),
    results: Object.fromEntries(listFromJson(analysisResults, row.results).map((result) => [result.kind, result])),
    tasks: listFromJson(jobActions, row.tasks),
    notes: listFromJson(notes, row.notes),
    letters: listFromJson(coverLetters, row.letters),
    blankLetters: (row.blank_letters as number[] | null) ?? [],
    versions: listFromJson(coverLetterVersions, row.versions),
    tailoredCv: fromJson(tailoredCvs, row.tailored_cv),
    rounds: listFromJson(interviewRounds, row.rounds),
    items: listFromJson(interviewItems, row.items),
    otherTags: (row.other_tags as string[] | null) ?? [],
    profile: fromJson(profiles, row.profile),
    experiences: listFromJson(experiences, row.experiences),
    educations: listFromJson(educations, row.educations),
    user: { firstName: user?.first_name ?? "", lastName: user?.last_name ?? "" },
    templates: listFromJson(letterTemplates, row.templates),
  };
}
