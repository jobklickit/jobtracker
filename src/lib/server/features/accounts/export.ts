// "Daten herunterladen" (GDPR Art. 15/20): a ZIP with `daten.json` and the uploaded CV
// under `lebenslauf/<file name>`. The JSON keeps its keys and the `{model, pk, fields}` rows, so a
// reader of older exports reads new ones. Every query is filtered by the signed-in user, never by an id from outside.
import { readFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative } from "node:path";
import { eq, getTableColumns, inArray, type SQL } from "drizzle-orm";
import { getTableConfig, type PgColumn, type PgTable } from "drizzle-orm/pg-core";
import { strToU8, zipSync } from "fflate";
import type { Ctx } from "../../context.ts";
import * as t from "../../db/schema/index.ts";
import { env } from "../../env.ts";

/** One dumped row: the model label, the primary key, every other column. */
export interface DumpRow {
  model: string;
  pk: unknown;
  fields: Record<string, unknown>;
}

/**
 * Field names: the database column, with `_id` dropped for a foreign key
 * (`owner_id` → `owner`). The single-column primary key becomes `pk`; tables keyed by several columns get `pk: null`
 * and keep every column in `fields`.
 */
function dump(table: PgTable, model: string, rows: Record<string, unknown>[]): DumpRow[] {
  const columns = Object.entries(getTableColumns(table));
  const config = getTableConfig(table);
  const foreign = new Set(config.foreignKeys.flatMap((key) => key.reference().columns.map((column) => column.name)));
  const primary = columns.filter(([, column]) => column.primary);
  const pkKey = primary.length === 1 ? primary[0]![0] : undefined;
  return rows.map((row) => {
    const fields: Record<string, unknown> = {};
    for (const [key, column] of columns) {
      if (key === pkKey) continue;
      const name = foreign.has(column.name) ? column.name.replace(/_id$/, "") : column.name;
      fields[name] = row[key] ?? null;
    }
    return { model, pk: pkKey ? row[pkKey] : null, fields };
  });
}

async function rows<T extends PgTable>(ctx: Ctx, table: T, model: string, where: SQL | undefined) {
  const selected = await ctx.db
    .select()
    .from(table as PgTable)
    .where(where);
  return dump(table, model, selected as Record<string, unknown>[]);
}

/** Everything stored for the user, as `{name: rows}`. */
export async function exportData(ctx: Ctx): Promise<Record<string, unknown>> {
  const userId = ctx.user.id;
  const [user] = await ctx.db.select().from(t.users).where(eq(t.users.id, userId));
  if (!user) throw new Error("signed-in user is missing");
  const profileIds = ctx.db.select({ id: t.profiles.id }).from(t.profiles).where(eq(t.profiles.userId, userId));
  const jobIds = ctx.db.select({ id: t.jobs.id }).from(t.jobs).where(eq(t.jobs.ownerId, userId));
  const letterIds = ctx.db
    .select({ id: t.coverLetters.id })
    .from(t.coverLetters)
    .where(inArray(t.coverLetters.jobId, jobIds));
  const byJob = (column: PgColumn) => inArray(column, jobIds);

  const llm = await rows(ctx, t.llmSettings, "ai.llmsettings", eq(t.llmSettings.userId, userId));
  for (const row of llm) row.fields.api_key = row.fields.api_key ? "(gespeichert, nicht exportiert)" : "";

  return {
    account: {
      email: user.email,
      // The old export had the login name here; logins are by e-mail now.
      username: user.email,
      first_name: user.firstName,
      last_name: user.lastName,
      date_joined: user.createdAt,
      last_login: user.lastLogin,
    },
    profile: await rows(ctx, t.profiles, "profiles.profile", eq(t.profiles.userId, userId)),
    listing_feedback: await rows(
      ctx,
      t.listingFeedback,
      "integrations.listingfeedback",
      eq(t.listingFeedback.ownerId, userId),
    ),
    experience: await rows(ctx, t.experiences, "profiles.experience", inArray(t.experiences.profileId, profileIds)),
    education: await rows(ctx, t.educations, "profiles.education", inArray(t.educations.profileId, profileIds)),
    jobs: await rows(ctx, t.jobs, "jobs.job", eq(t.jobs.ownerId, userId)),
    snapshots: await rows(ctx, t.jobSnapshots, "jobs.jobsnapshot", byJob(t.jobSnapshots.jobId)),
    // One analysis per job now, plus its AI results by kind.
    analyses: await rows(ctx, t.jobAnalysis, "jobs.jobanalysis", byJob(t.jobAnalysis.jobId)),
    analysis_results: await rows(ctx, t.analysisResults, "analysis.analysisresult", byJob(t.analysisResults.jobId)),
    imports: await rows(ctx, t.jobImports, "jobs.jobimport", byJob(t.jobImports.jobId)),
    notes: await rows(ctx, t.notes, "jobs.note", eq(t.notes.ownerId, userId)),
    interview_items: await rows(ctx, t.interviewItems, "jobs.interviewitem", byJob(t.interviewItems.jobId)),
    interview_rounds: await rows(ctx, t.interviewRounds, "jobs.interviewsession", byJob(t.interviewRounds.jobId)),
    actions: await rows(ctx, t.jobActions, "planner.jobaction", eq(t.jobActions.ownerId, userId)),
    contacts: await rows(ctx, t.contacts, "jobs.contact", byJob(t.contacts.jobId)),
    cover_letters: await rows(ctx, t.coverLetters, "jobs.coverletter", byJob(t.coverLetters.jobId)),
    cover_letter_versions: await rows(
      ctx,
      t.coverLetterVersions,
      "jobs.coverletterversion",
      inArray(t.coverLetterVersions.letterId, letterIds),
    ),
    tailored_cvs: await rows(ctx, t.tailoredCvs, "jobs.tailoredcv", byJob(t.tailoredCvs.jobId)),
    // The old document request lease table is gone (the queue replaced it); the key stays for readers.
    document_requests: [],
    ai_settings: llm,
    ai_allowance: await rows(ctx, t.aiAllowances, "ai.aiallowance", eq(t.aiAllowances.userId, userId)),
    ai_usage: await rows(ctx, t.aiUsage, "ai.aiusage", eq(t.aiUsage.userId, userId)),
  };
}

/** Datetimes as ISO 8601 in UTC with "Z", milliseconds only when not zero. */
function encode(this: Record<string, unknown>, key: string, value: unknown): unknown {
  const raw = this[key];
  if (raw instanceof Date) return raw.getUTCMilliseconds() ? value : raw.toISOString().replace(".000Z", "Z");
  return value;
}

/** The uploaded CV's bytes and file name, or null when none is stored or the file is gone. */
async function cvFile(ctx: Ctx): Promise<{ name: string; bytes: Uint8Array } | null> {
  const [profile] = await ctx.db
    .select({ cvPath: t.profiles.cvPath })
    .from(t.profiles)
    .where(eq(t.profiles.userId, ctx.user.id));
  if (!profile?.cvPath) return null;
  const root = env.uploadsDir;
  const file = join(root, profile.cvPath);
  const inside = relative(root, file);
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) return null;
  try {
    return { name: basename(file), bytes: new Uint8Array(await readFile(file)) };
  } catch {
    return null;
  }
}

/** The ZIP: `daten.json` (pretty, UTF-8) and `lebenslauf/<file name>` if a CV is uploaded. */
export async function exportArchive(ctx: Ctx): Promise<Uint8Array> {
  const data = JSON.stringify(await exportData(ctx), encode, 2);
  const files: Record<string, Uint8Array> = { "daten.json": strToU8(data) };
  const cv = await cvFile(ctx);
  if (cv) files[`lebenslauf/${cv.name}`] = cv.bytes;
  return zipSync(files, { level: 6 });
}

/** The download's file name, dated by today in Berlin: `jobklickit-daten-YYYY-MM-DD.zip`. */
export function exportFileName(now = new Date()): string {
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(now);
  return `jobklickit-daten-${day}.zip`;
}
