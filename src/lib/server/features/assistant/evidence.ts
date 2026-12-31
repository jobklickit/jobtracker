// Everything the workspace assistant may read of one account: job summaries and
// one record per saved thing, each with its page in the app. Read-only and owner-scoped: every query starts at the
// user's own rows, child rows only through the user's jobs. Values as the old code serialised them (timestamps as
// Python's isoformat, decimals as text).
import { and, asc, desc, eq, inArray, isNull, or } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import {
  analysisResults,
  contacts,
  coverLetters,
  coverLetterVersions,
  educations,
  experiences,
  feedback,
  interviewItems,
  interviewRounds,
  jobActions,
  jobAnalysis,
  jobImports,
  jobs,
  jobSnapshots,
  listingFeedback,
  notes,
  profiles,
  users,
} from "../../db/schema/index.ts";
import { env } from "../../env.ts";
import { mailSubject } from "../documents/rules.ts";
import { pyIso } from "../mcp/json.ts";
import type { EvidenceRecord, Json, JobSummary } from "./rules.ts";

type Job = typeof jobs.$inferSelect;

/** Values as Python's `_value` wrote them: timestamps ISO with +00:00, everything else as it is. */
function data(row: Record<string, unknown>): Record<string, Json> {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, value instanceof Date ? pyIso(value) : ((value ?? null) as Json)]),
  );
}

const app = (path: string) => env.appSiteUrl + path;
const jobUrl = (id: number) => app(`/jobs/${id}`);
/** Old `str(job)`: "<title or url> @ <company>", or without a company the title or the url. */
const jobName = (job: Job) => {
  const name = job.title || job.url;
  return job.company ? `${name} @ ${job.company}` : name;
};

const LABELS: Record<string, string> = {
  note: "Notiz",
  interview_session: "Gesprächsrunde und Rückblick",
  interview_item: "Gesprächsvorbereitung",
  document: "Dokument",
  contact: "Kontakt",
  snapshot: "Gespeicherte Anzeige",
  analysis: "Auswertung",
  import: "Erfassung der Anzeige",
};
const VOTES: Record<number, string> = { [-1]: "Uninteressant", 1: "Interessant" };

export interface Evidence {
  jobs: JobSummary[];
  records: EvidenceRecord[];
  profile: Record<string, Json> | null;
}

export async function loadEvidence(ctx: Ctx): Promise<Evidence> {
  const owned = await ctx.db
    .select()
    .from(jobs)
    .where(eq(jobs.ownerId, ctx.user.id))
    .orderBy(desc(jobs.updatedAt), desc(jobs.id));
  const byId = new Map(owned.map((job) => [job.id, job]));
  const ids = owned.map((job) => job.id);
  const records: EvidenceRecord[] = owned.map((job) => ({
    id: `job:${job.id}`,
    kind: "job",
    job_id: String(job.id),
    label: jobName(job),
    url: jobUrl(job.id),
    data: data({
      url: job.url,
      canonical_url: job.canonicalUrl,
      title: job.title,
      company: job.company,
      location: job.location,
      status: job.status,
      application_date: job.applicationDate,
      interview_date: job.interviewDate,
      offer_date: job.offerDate,
      work_mode: job.workMode,
      commute_minutes: job.commuteMinutes,
      commute_mode: job.commuteMode,
      tags: job.tags,
      created_at: job.createdAt,
      updated_at: job.updatedAt,
      viewed_at: job.viewedAt,
      is_unread: job.viewedAt === null,
      listing_unavailable_at: job.listingUnavailableAt,
    }),
  }));
  const ofJob = (kind: string, row: { id: number; jobId: number }, fields: Record<string, unknown>) => {
    const job = byId.get(row.jobId);
    // A concurrent deletion must not resolve a source from another account.
    if (job)
      records.push({
        id: `${kind}:${row.id}`,
        kind,
        job_id: String(job.id),
        label: `${LABELS[kind]}: ${jobName(job)}`,
        url: jobUrl(job.id),
        data: data(fields),
      });
  };
  if (ids.length) {
    const [
      noteRows,
      roundRows,
      itemRows,
      letterRows,
      contactRows,
      importRows,
      snapshotRows,
      analysisRows,
      resultRows,
      versionRows,
      roundContacts,
    ] = await Promise.all([
      ctx.db.select().from(notes).where(inArray(notes.jobId, ids)).orderBy(asc(notes.id)),
      ctx.db.select().from(interviewRounds).where(inArray(interviewRounds.jobId, ids)).orderBy(asc(interviewRounds.id)),
      ctx.db.select().from(interviewItems).where(inArray(interviewItems.jobId, ids)).orderBy(asc(interviewItems.id)),
      ctx.db.select().from(coverLetters).where(inArray(coverLetters.jobId, ids)).orderBy(asc(coverLetters.id)),
      ctx.db.select().from(contacts).where(inArray(contacts.jobId, ids)).orderBy(asc(contacts.id)),
      ctx.db.select().from(jobImports).where(inArray(jobImports.jobId, ids)).orderBy(asc(jobImports.id)),
      ctx.db.select().from(jobSnapshots).where(inArray(jobSnapshots.jobId, ids)).orderBy(asc(jobSnapshots.id)),
      ctx.db.select().from(jobAnalysis).where(inArray(jobAnalysis.jobId, ids)).orderBy(asc(jobAnalysis.jobId)),
      ctx.db
        .select()
        .from(analysisResults)
        .where(and(inArray(analysisResults.jobId, ids), eq(analysisResults.status, "ready")))
        .orderBy(asc(analysisResults.jobId), asc(analysisResults.kind)),
      ctx.db
        .select({ version: coverLetterVersions, jobId: coverLetters.jobId })
        .from(coverLetterVersions)
        .innerJoin(coverLetters, eq(coverLetters.id, coverLetterVersions.letterId))
        .where(inArray(coverLetters.jobId, ids))
        .orderBy(asc(coverLetterVersions.id)),
      ctx.db
        .selectDistinct({ contactId: interviewRounds.contactId })
        .from(interviewRounds)
        .where(inArray(interviewRounds.jobId, ids)),
    ]);
    for (const n of noteRows)
      if (n.jobId !== null)
        ofJob(
          "note",
          { id: n.id, jobId: n.jobId },
          {
            kind: n.kind,
            text: n.text,
            source: n.source,
            is_interview: n.isInterview,
            created_at: n.createdAt,
          },
        );
    for (const r of roundRows)
      ofJob("interview_session", r, {
        name: r.name,
        position: r.position,
        mode: r.mode,
        location: r.location,
        end_time: r.endTime,
        appointment_id: r.appointmentId,
        contact_id: r.contactId,
        reflection: r.reflection,
        rating: r.rating,
        updated_at: r.updatedAt,
      });
    for (const i of itemRows)
      ofJob("interview_item", i, {
        kind: i.kind,
        prompt: i.prompt,
        tip: i.tip,
        answer: i.answer,
        prepared: i.prepared,
        selected: i.selected,
        source: i.source,
        source_note_id: i.sourceNoteId,
        created_at: i.createdAt,
        updated_at: i.updatedAt,
      });
    for (const d of letterRows)
      ofJob("document", d, {
        kind: d.kind,
        title: d.title,
        language: d.language,
        mail_subject: mailSubject(d, byId.get(d.jobId)?.title ?? ""),
        text: d.text,
        contact_id: d.contactId,
        updated_at: d.updatedAt,
      });
    const inInterview = new Set(roundContacts.map((row) => row.contactId));
    for (const c of contactRows)
      ofJob("contact", c, {
        salutation: c.salutation,
        name: c.name,
        role: c.role,
        email: c.email,
        phone: c.phone,
        in_interview: inInterview.has(c.id),
      });
    for (const i of importRows)
      ofJob("import", i, {
        source: i.source,
        state: i.state,
        attempts: i.attempts,
        error: i.error,
        started_at: null,
        updated_at: i.updatedAt,
      });
    for (const s of snapshotRows)
      ofJob("snapshot", s, {
        captured_at: s.capturedAt,
        source_url: s.sourceUrl,
        source: s.source,
        page_title: s.pageTitle,
        raw_text: s.rawText,
        structured_data: s.structuredData,
      });
    for (const a of analysisRows) {
      const results = Object.fromEntries(
        resultRows.filter((r) => r.jobId === a.jobId).map((r) => [r.kind, r.data as Json]),
      );
      ofJob(
        "analysis",
        { id: a.jobId, jobId: a.jobId },
        {
          snapshot_id: a.snapshotId,
          title: a.title,
          company: a.company,
          location: a.location,
          description: a.description,
          employment_type: a.employmentType,
          remote_type: a.remoteType,
          salary_min: a.salaryMin,
          salary_max: a.salaryMax,
          salary_currency: a.salaryCurrency,
          // The old JSON blob held what the parser found and the AI results by kind; only what is set.
          analysis_data: {
            ...(a.datePosted ? { date_posted: a.datePosted } : {}),
            ...(a.validThrough ? { valid_through: a.validThrough } : {}),
            ...(a.contractTerm ? { contract_term: a.contractTerm } : {}),
            ...results,
          },
          error: a.error,
          created_at: a.updatedAt,
        },
      );
    }
    for (const { version, jobId } of versionRows) {
      const job = byId.get(jobId);
      if (job)
        records.push({
          id: `document_version:${version.id}`,
          kind: "document_version",
          job_id: String(job.id),
          label: `Dokumentversion: ${jobName(job)}`,
          url: jobUrl(job.id),
          data: data({ letter_id: version.letterId, text: version.text, created_at: version.createdAt }),
        });
    }
  }
  // Tasks: general ones and those of the user's own jobs (a corrupt row on a foreign job is left out).
  const actions = await ctx.db
    .select()
    .from(jobActions)
    .where(
      and(
        eq(jobActions.ownerId, ctx.user.id),
        ids.length ? or(isNull(jobActions.jobId), inArray(jobActions.jobId, ids)) : isNull(jobActions.jobId),
      ),
    )
    .orderBy(asc(jobActions.id));
  for (const a of actions) {
    const job = a.jobId === null ? undefined : byId.get(a.jobId);
    records.push({
      id: `action:${a.id}`,
      kind: "action",
      job_id: job ? String(job.id) : null,
      label: `Aufgabe: ${a.title}`,
      url: job ? `${jobUrl(job.id)}#action-${a.id}` : app("/"),
      data: data({
        title: a.title,
        due_date: a.dueDate,
        due_time: a.dueTime,
        is_interview: a.isInterview,
        completed: a.completed,
        dismissed: a.dismissed,
        suggestion_key: a.suggestionKey,
      }),
    });
  }
  const [feedbackRows, voteRows, [profile], [user]] = await Promise.all([
    ctx.db.select().from(feedback).where(eq(feedback.userId, ctx.user.id)).orderBy(asc(feedback.id)),
    ctx.db
      .select()
      .from(listingFeedback)
      .where(eq(listingFeedback.ownerId, ctx.user.id))
      .orderBy(asc(listingFeedback.id)),
    ctx.db.select().from(profiles).where(eq(profiles.userId, ctx.user.id)),
    ctx.db
      .select({ firstName: users.firstName, lastName: users.lastName })
      .from(users)
      .where(eq(users.id, ctx.user.id)),
  ]);
  for (const f of feedbackRows)
    records.push({
      id: `feedback:${f.id}`,
      kind: "feedback",
      job_id: null,
      label: "Dein App-Feedback",
      url: app("/feedback"),
      data: data({ text: f.text, page: f.page, created_at: f.createdAt }),
    });
  for (const v of voteRows)
    records.push({
      id: `listing_feedback:${v.id}`,
      kind: "listing_feedback",
      job_id: null,
      label: `${VOTES[v.vote] ?? v.vote}: ${v.title}`,
      url: app("/profile#preferences"),
      data: data({ canonical_url: v.canonicalUrl, title: v.title, vote: v.vote, updated_at: v.updatedAt }),
    });
  let profileData: Record<string, Json> | null = null;
  if (profile) {
    profileData = data({
      city: profile.city,
      country: profile.country,
      skills: profile.skills,
      wanted_job_types: profile.wantedJobTypes,
      wanted_fields: profile.wantedFields,
      excluded_keywords: profile.excludedKeywords,
      search_notes: profile.searchNotes,
      writing_style: profile.writingStyle,
      writing_notes: profile.writingNotes,
      ai_parsing: profile.aiParsing,
      ai_matching: profile.aiMatching,
      name: `${user?.firstName ?? ""} ${user?.lastName ?? ""}`.trim(),
      // Uploaded originals aren't silently represented as if their full text was read.
      cv_uploaded: Boolean(profile.cvPath),
    });
    const profileUrl = app("/profile");
    records.push({
      id: `profile:${profile.id}`,
      kind: "profile",
      job_id: null,
      label: "Dein Profil und deine Suchwünsche",
      url: profileUrl,
      data: profileData,
    });
    const [experienceRows, educationRows] = await Promise.all([
      ctx.db.select().from(experiences).where(eq(experiences.profileId, profile.id)).orderBy(asc(experiences.id)),
      ctx.db.select().from(educations).where(eq(educations.profileId, profile.id)).orderBy(asc(educations.id)),
    ]);
    for (const e of experienceRows)
      records.push({
        id: `experience:${e.id}`,
        kind: "experience",
        job_id: null,
        label: "Berufserfahrung",
        url: profileUrl,
        data: data({
          title: e.title,
          company: e.company,
          location: e.location,
          start: e.start,
          end: e.end,
          description: e.description,
        }),
      });
    for (const e of educationRows)
      records.push({
        id: `education:${e.id}`,
        kind: "education",
        job_id: null,
        label: "Ausbildung",
        url: profileUrl,
        data: data({
          institution: e.institution,
          degree: e.degree,
          location: e.location,
          start: e.start,
          end: e.end,
          description: e.description,
        }),
      });
  }
  const summaries: JobSummary[] = owned.map((job) => ({
    id: `job:${job.id}`,
    title: job.title,
    company: job.company,
    location: job.location,
    status: job.status,
    saved_at: pyIso(job.createdAt),
    application_date: job.applicationDate,
    interview_date: job.interviewDate,
    offer_date: job.offerDate,
    viewed_at: job.viewedAt ? pyIso(job.viewedAt) : null,
    is_unread: job.viewedAt === null,
    url: jobUrl(job.id),
  }));
  return { jobs: summaries, records, profile: profileData };
}
