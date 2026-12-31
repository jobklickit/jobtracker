// What the job page's Unterlagen card, document view and Lebenslauf tab read.
// One query function for the page's load; it never calls the AI.
// Labels (kinds, styles, fonts, languages, parts, layouts) live in lib/copy/documents.ts, not in the data.
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import type { Db } from "../../db/client.ts";
import {
  analysisResults,
  contacts,
  coverLetters,
  coverLetterVersions,
  educations,
  experiences,
  jobAnalysis,
  jobs,
  jobSnapshots,
  profiles,
  tailoredCvs,
  users,
  type FitData,
  type RequirementsData,
} from "../../db/schema/index.ts";
import { NotFoundError } from "../../errors.ts";
import type { Tx } from "../../idempotency.ts";
import { limit } from "../../limits.ts";
import { aiStatus } from "../../ai/client.ts";
import { jobPageRows } from "../jobs/page-rows.ts";
import { berlinToday } from "../jobs/rules.ts";
import { plainText } from "../analysis/highlight.ts";
import { sanitizeDescription } from "../jobs/sanitize.ts";
import { adLanguage, profileCv, rendered, type CvContent, type CvLanguage, type CvProfile } from "./cv.ts";
import {
  contactLabel,
  displayTitle,
  LETTER_WORDS,
  mailDrafts,
  mailSubject,
  startersFor,
  subjectsFor,
  type Evidence,
} from "./rules.ts";

export interface DocumentVersion {
  id: number;
  text: string;
  createdAt: Date;
}

export interface JobDocument {
  id: number;
  kind: "letter" | "formal" | "text";
  /** The typed subject; "" = automatic for a letter. */
  title: string;
  /** The tab's name: the subject, else the kind's label. */
  label: string;
  text: string;
  /** The subject as sent: the typed one, else the default in the letter's language. */
  mailSubject: string;
  language: string;
  contact: number | null;
  outline: string[];
  /** The user's length target; null = the default (writing notes, else `defaultWords` for a letter). */
  wordTarget: number | null;
  updatedAt: Date;
  /** Newest first, at most LETTER_VERSIONS. */
  versions: DocumentVersion[];
}

export interface TailoredCvView {
  cv: CvContent;
  tailored: boolean;
  changes: { key: string; title: string; why: string; applied: boolean }[];
  layout: string;
  length: number;
  language: CvLanguage;
  /** Download the profile's own PDF instead (only while one is uploaded). */
  useUpload: boolean;
  /** The uploaded CV's file name, "" without one. */
  upload: string;
  /** Null until the first change of the Lebenslauf tab. */
  updatedAt: Date | null;
}

export interface DocumentsData {
  documents: JobDocument[];
  /** The open document: `?doc=<id>`, else the first. */
  selected: number | null;
  /** `?doc=cv`: the Lebenslauf tab is open. */
  cvOpen: boolean;
  /** "Lebenslauf (angepasst)" in the Unterlagen card; null before the Lebenslauf tab was used. */
  tailoredCv: { tailored: boolean; updatedAt: Date } | null;
  /** What the profile comparison found for this job's requirements ("Belege einbauen"); only once a letter exists. */
  evidence: Evidence[];
  /** The letterhead. */
  sender: { name: string; street: string; postalCode: string; city: string; email: string; phone: string };
  /** Profile-wide writing settings, shared by every document. */
  writing: { style: string; notes: string; font: string };
  /** Default subject per language ("" = automatic first). */
  subjects: Record<string, string>;
  /** "Vorlage einfügen": letter skeletons per language; formal ones with "…" as body. */
  templates: Record<string, string>;
  formalTemplates: Record<string, string>;
  /** "Oder mit Vorlage": the mail drafts a free text can start from. */
  starters: { key: string; subject: string }[];
  /** "Aus Vorlage": texts saved with "Als Vorlage speichern", newest first. */
  savedTemplates: { id: number; name: string; kind: string; preview: string }[];
  limits: { text: number; notes: number; documents: number; templates: number };
  /** The length target of a letter without one of its own. */
  defaultWords: number;
  /** "YYYY-MM-DD", Berlin: the letterhead's date. */
  today: string;
  /** The user can use AI now. */
  canGenerate: boolean;
  cv: TailoredCvView;
}

type Reader = Db | Tx;

/** The user's job; a missing or foreign one throws NotFoundError. */
export async function ownedJob(db: Reader, ctx: Ctx, jobId: number, { lock = false } = {}) {
  const query = db
    .select({
      id: jobs.id,
      title: jobs.title,
      company: jobs.company,
      location: jobs.location,
      applicationDate: jobs.applicationDate,
    })
    .from(jobs)
    .where(and(eq(jobs.id, jobId), eq(jobs.ownerId, ctx.user.id)));
  const [job] = lock ? await query.for("update") : await query;
  if (!job) throw new NotFoundError();
  return job;
}

export type OwnedJob = Awaited<ReturnType<typeof ownedJob>>;

/** The applicant: full name and the profile's letter fields (defaults without a profile row). */
export async function writer(db: Reader, ctx: Ctx) {
  const [row] = await db
    .select({
      firstName: users.firstName,
      lastName: users.lastName,
      street: profiles.street,
      postalCode: profiles.postalCode,
      city: profiles.city,
      email: profiles.email,
      phone: profiles.phone,
      website: profiles.website,
      skills: profiles.skills,
      writingStyle: profiles.writingStyle,
      writingNotes: profiles.writingNotes,
      letterFont: profiles.letterFont,
      cvPath: profiles.cvPath,
      profileId: profiles.id,
    })
    .from(users)
    .leftJoin(profiles, eq(profiles.userId, users.id))
    .where(eq(users.id, ctx.user.id));
  return writerOf(row ?? null, row?.profileId ? { ...row, id: row.profileId } : null);
}

type WriterFields =
  | "id"
  | "street"
  | "postalCode"
  | "city"
  | "email"
  | "phone"
  | "website"
  | "skills"
  | "writingStyle"
  | "writingNotes"
  | "letterFont"
  | "cvPath";

/** `writer` from rows already read: the user's names and the profile (null without one). */
export function writerOf(
  user: { firstName: string; lastName: string } | null,
  profile: { [K in WriterFields]: (typeof profiles.$inferSelect)[K] | null } | null,
) {
  const name = `${user?.firstName ?? ""} ${user?.lastName ?? ""}`.trim();
  return {
    name,
    street: profile?.street ?? "",
    postalCode: profile?.postalCode ?? "",
    city: profile?.city ?? "",
    email: profile?.email ?? "",
    phone: profile?.phone ?? "",
    website: profile?.website ?? "",
    skills: Array.isArray(profile?.skills) ? profile.skills : [],
    writingStyle: profile?.writingStyle ?? "sachlich",
    writingNotes: profile?.writingNotes ?? "",
    letterFont: profile?.letterFont ?? "Liberation Sans",
    cvPath: profile?.cvPath ?? "",
    profileId: profile?.id ?? null,
  };
}

export type Writer = Awaited<ReturnType<typeof writer>>;

/** The profile's CV material in the profile's order (experience newest start first; education by end, then start). */
export async function cvProfile(db: Reader, who: Writer): Promise<CvProfile> {
  const [experience, education] = who.profileId
    ? await Promise.all([
        db
          .select()
          .from(experiences)
          .where(eq(experiences.profileId, who.profileId))
          .orderBy(desc(experiences.start), asc(experiences.id)),
        db
          .select()
          .from(educations)
          .where(eq(educations.profileId, who.profileId))
          .orderBy(
            sql`${educations.end} desc nulls first`,
            sql`${educations.start} desc nulls last`,
            asc(educations.id),
          ),
      ])
    : [[], []];
  return cvProfileOf(who, experience, education);
}

/** `cvProfile` from the entries already read, in the profile's order. */
export function cvProfileOf(
  who: Writer,
  experience: (typeof experiences.$inferSelect)[],
  education: (typeof educations.$inferSelect)[],
): CvProfile {
  return {
    name: who.name,
    postalCode: who.postalCode,
    city: who.city,
    email: who.email,
    phone: who.phone,
    website: who.website,
    skills: who.skills,
    experiences: experience,
    educations: education,
  };
}

/** The ad as plain text: the analysed description, else the newest capture's text ("" without either). */
export async function posting(db: Reader, jobId: number): Promise<string> {
  const [analysis] = await db
    .select({ description: jobAnalysis.description })
    .from(jobAnalysis)
    .where(eq(jobAnalysis.jobId, jobId));
  const text = postingOf(analysis?.description ?? null, null);
  if (text) return text;
  const [snapshot] = await db
    .select({ text: jobSnapshots.rawText })
    .from(jobSnapshots)
    .where(eq(jobSnapshots.jobId, jobId))
    .orderBy(desc(jobSnapshots.capturedAt), desc(jobSnapshots.id))
    .limit(1);
  return snapshot?.text ?? "";
}

/** `posting` from the analysed description and the newest capture's text (null: none). */
function postingOf(description: string | null, newestCapture: string | null): string {
  const text = description ? plainText(sanitizeDescription(description)) : "";
  return text || (newestCapture ?? "");
}

/** The job's documents with their versions, in creation order. */
export async function listDocuments(db: Reader, jobId: number, jobTitle: string): Promise<JobDocument[]> {
  const rows = await db.select().from(coverLetters).where(eq(coverLetters.jobId, jobId)).orderBy(asc(coverLetters.id));
  const versions = rows.length
    ? await db
        .select()
        .from(coverLetterVersions)
        .where(
          inArray(
            coverLetterVersions.letterId,
            rows.map((row) => row.id),
          ),
        )
        .orderBy(desc(coverLetterVersions.createdAt), desc(coverLetterVersions.id))
    : [];
  return rows.map((row) => toDocument(row, jobTitle, versions));
}

export function toDocument(
  row: typeof coverLetters.$inferSelect,
  jobTitle: string,
  versions: (typeof coverLetterVersions.$inferSelect)[],
): JobDocument {
  return {
    id: row.id,
    kind: row.kind as JobDocument["kind"],
    title: row.title,
    label: displayTitle(row),
    text: row.text,
    mailSubject: mailSubject(row, jobTitle),
    language: row.language,
    contact: row.contactId,
    outline: Array.isArray(row.outline) ? row.outline : [],
    wordTarget: row.wordTarget,
    updatedAt: row.updatedAt,
    versions: versions
      .filter((version) => version.letterId === row.id)
      .map((version) => ({ id: version.id, text: version.text, createdAt: version.createdAt })),
  };
}

/** One document of the job, as the editor shows it (the autosave's answer). */
export async function oneDocument(db: Reader, ctx: Ctx, jobId: number, documentId: number): Promise<JobDocument> {
  const job = await ownedJob(db, ctx, jobId);
  const [row] = await db
    .select()
    .from(coverLetters)
    .where(and(eq(coverLetters.id, documentId), eq(coverLetters.jobId, jobId)));
  if (!row) throw new NotFoundError();
  const versions = await db
    .select()
    .from(coverLetterVersions)
    .where(eq(coverLetterVersions.letterId, row.id))
    .orderBy(desc(coverLetterVersions.createdAt), desc(coverLetterVersions.id));
  return toDocument(row, job.title, versions);
}

/**
 * "Belege einbauen": the job's requirements the profile comparison found evidence for, in the requirements' order,
 * at most 12. Read from the stored fit result.
 */
export async function evidenceItems(db: Reader, jobId: number, max = 12): Promise<Evidence[]> {
  const rows = await db
    .select({ kind: analysisResults.kind, data: analysisResults.data, status: analysisResults.status })
    .from(analysisResults)
    .where(and(eq(analysisResults.jobId, jobId), inArray(analysisResults.kind, ["requirements", "fit"])));
  return evidenceOf(rows, max);
}

/** `evidenceItems` from the job's AI results already read. */
function evidenceOf(
  rows: Pick<typeof analysisResults.$inferSelect, "kind" | "data" | "status">[],
  max: number,
): Evidence[] {
  const requirements = rows.find((row) => row.kind === "requirements")?.data as RequirementsData | null | undefined;
  const fitRow = rows.find((row) => row.kind === "fit" && row.status === "ready");
  const fit = (fitRow?.data as FitData | null | undefined)?.items ?? {};
  const names = [...(requirements?.required ?? []), ...(requirements?.optional ?? [])].map((skill) => skill.name);
  const order = names.length ? names : Object.keys(fit);
  const items: Evidence[] = [];
  for (const name of order) {
    const item = fit[name];
    if (!item || (item.status !== "belegt" && item.status !== "teilweise")) continue;
    const evidence = (item.evidence ?? "").trim();
    if (evidence) items.push({ name, evidence: evidence.slice(0, 300), source: item.source ?? "" });
  }
  return items.slice(0, max);
}

/** The Lebenslauf tab: the profile's CV with the job's applied changes and the PDF settings. */
export async function tailoredCvView(db: Reader, ctx: Ctx, job: OwnedJob, who?: Writer): Promise<TailoredCvView> {
  who ??= await writer(db, ctx);
  const [stored] = await db.select().from(tailoredCvs).where(eq(tailoredCvs.jobId, job.id));
  const language = (stored?.language as CvLanguage | undefined) ?? (await guessLanguage(db, job.id));
  return tailoredCvOf(stored ?? null, language, await cvProfile(db, who), who);
}

/** `tailoredCvView` from what was read: the stored settings, the CV's language, the profile's CV material. */
function tailoredCvOf(
  stored: typeof tailoredCvs.$inferSelect | null,
  language: CvLanguage,
  profile: CvProfile,
  who: Writer,
): TailoredCvView {
  // Before the first change the entries' dates are German ("seit"), whatever the guessed language (as before).
  const base = profileCv(profile, (stored?.language as CvLanguage | undefined) ?? "de");
  return {
    cv: rendered(base, stored),
    tailored: Boolean(stored && Object.keys(stored.data ?? {}).length),
    changes: stored?.changes ?? [],
    layout: stored?.layout ?? "klassisch",
    length: stored?.length ?? 1,
    language,
    useUpload: Boolean(stored?.useUpload && who.cvPath),
    upload: who.cvPath ? (who.cvPath.split("/").at(-1) ?? "") : "",
    updatedAt: stored?.updatedAt ?? null,
  };
}

/** The CV's language before it was set: the letter's (de, en), else what the ad reads as. */
export async function guessLanguage(db: Reader, jobId: number): Promise<CvLanguage> {
  const [letter] = await db
    .select({ language: coverLetters.language })
    .from(coverLetters)
    .where(and(eq(coverLetters.jobId, jobId), eq(coverLetters.kind, "letter"), sql`${coverLetters.language} <> ''`))
    .orderBy(asc(coverLetters.id))
    .limit(1);
  return languageOf(letter?.language ?? null, () => posting(db, jobId));
}

/** `guessLanguage` from the first letter's language (null: none) and the ad's text. */
async function languageOf(letter: string | null, ad: () => Promise<string> | string): Promise<CvLanguage> {
  if (letter === "de" || letter === "en") return letter;
  return adLanguage(null, await ad());
}

/** The job's contacts in the order they were added. */
export function jobContacts(db: Reader, jobId: number) {
  return db.select().from(contacts).where(eq(contacts.jobId, jobId)).orderBy(asc(contacts.id));
}

/**
 * The job page's documents part. `doc` is the page's `?doc=` (`cv` opens the Lebenslauf). Throws NotFoundError for a
 * missing or foreign job.
 */
export async function jobDocuments(
  ctx: Ctx,
  jobId: number,
  { doc = null as string | null } = {},
): Promise<DocumentsData> {
  // The job's and the owner's rows as the page reads them (features/jobs/page-rows.ts).
  const [page, ai] = await Promise.all([jobPageRows(ctx, jobId), aiStatus(ctx)]);
  if (!page) throw new NotFoundError();
  const job: OwnedJob = {
    id: page.job.id,
    title: page.job.title,
    company: page.job.company,
    location: page.job.location,
    applicationDate: page.job.applicationDate,
  };
  const who = writerOf(page.user, page.profile);
  const documents = page.letters.map((row) => toDocument(row, job.title, page.versions));
  const people = page.contacts;
  const templates = page.templates;
  const letter = documents.find((document) => document.kind === "letter");
  const letterContact = letter?.contact ? people.find((person) => person.id === letter.contact) : undefined;
  const drafts = mailDrafts(job, who.name, [...(letterContact ? [letterContact] : []), ...people]).drafts;
  const selected = documents.find((document) => String(document.id) === doc)?.id ?? documents[0]?.id ?? null;
  const stored = page.tailoredCv;
  // The CV's language before it was set: the first letter with one, else the ad's (guessLanguage).
  const firstLanguage = page.letters.find((row) => row.kind === "letter" && row.language !== "")?.language ?? null;
  const language =
    (stored?.language as CvLanguage | undefined) ??
    (await languageOf(firstLanguage, () =>
      postingOf(page.analysis?.description ?? null, page.snapshots[0]?.rawText ?? null),
    ));
  return {
    documents,
    selected,
    cvOpen: doc === "cv",
    tailoredCv: stored
      ? { tailored: Boolean(Object.keys(stored.data ?? {}).length), updatedAt: stored.updatedAt }
      : null,
    evidence: letter
      ? evidenceOf(
          (["requirements", "fit"] as const).flatMap((kind) => page.results[kind] ?? []),
          12,
        )
      : [],
    sender: {
      name: who.name,
      street: who.street,
      postalCode: who.postalCode,
      city: who.city,
      email: who.email,
      phone: who.phone,
    },
    writing: { style: who.writingStyle, notes: who.writingNotes, font: who.letterFont },
    subjects: subjectsFor(job.title),
    templates: startersFor(who.name),
    formalTemplates: startersFor(who.name, false),
    starters: drafts.map((draft) => ({ key: draft.key, subject: draft.subject })),
    savedTemplates: templates.map((template) => ({
      id: template.id,
      name: template.name,
      kind: template.kind,
      preview: template.text.split(/\s+/).filter(Boolean).join(" ").slice(0, 120),
    })),
    limits: {
      text: limit("LETTER"),
      notes: limit("TEXT"),
      documents: limit("DOCUMENTS_PER_JOB"),
      templates: limit("LETTER_TEMPLATES"),
    },
    defaultWords: LETTER_WORDS,
    today: berlinToday(),
    canGenerate: ai.available,
    cv: tailoredCvOf(stored, language, cvProfileOf(who, page.experiences, page.educations), who),
  };
}

export { contactLabel };
