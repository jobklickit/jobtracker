// The job page's server state: one
// query function for the whole page, owner-scoped, so a foreign or missing job is a 404. Plain data only: labels,
// links and formatting are the components' (brief rule 5). The other sections (notes, planner, Passung, documents,
// interview) have their own queries; all of them read the job's rows from one statement (page-rows.ts).
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { jobs } from "../../db/schema/index.ts";
import type { JobStatus } from "../../db/schema/index.ts";
import { NotFoundError } from "../../errors.ts";
import { env } from "../../env.ts";
import { commuteCurrent, estimateState, homeAddress, jobPlace, type EstimateState } from "./commute.ts";
import { postingChanges } from "./posting-changes.ts";
import { jobPageRows } from "./page-rows.ts";
import { progressSteps, reached, step } from "./rules.ts";
import { sanitizeDescription } from "./sanitize.ts";
import { hostOf } from "./urls.ts";
import { summaries, type AdTerm, type CompanySection, type DigestSection } from "../analysis/summary-page.ts";

/** At most this many of the user's other tags are offered by "+ Tag". */
export const KNOWN_TAGS = 30;

export interface PageContact {
  id: number;
  salutation: string;
  name: string;
  role: string;
  email: string;
  phone: string;
}

export interface PageSnapshot {
  changes?: string[];
  id: number;
  capturedAt: Date;
  title: string;
  /** Only http(s) links; anything else is left out. */
  url: string;
  text: string;
}

export interface JobPage {
  id: number;
  title: string;
  company: string;
  location: string;
  url: string;
  host: string;
  status: JobStatus;
  archived: boolean;
  /** REJECTED: closed by the company or (withdrawn) by the user. */
  closed: boolean;
  /** Position on the rail; -1 once closed. */
  step: number;
  /** The furthest step, also while closed. */
  reached: number;
  /** The four steps' dates: saved (local date), application, interview, offer. */
  progress: { status: JobStatus; date: string | null }[];
  closedDate: string | null;
  withdrawn: boolean;
  offerAcceptedDate: string | null;
  applicationDate: string | null;
  workMode: string;
  tags: string[];
  /** The user's tags on other jobs, most used first, without this job's. */
  knownTags: string[];
  interest: number | null;
  /** The ad went offline (availability check). */
  listingUnavailable: boolean;
  /** The listing is still being fetched or parsed; the page refreshes until it is not. */
  processing: boolean;
  import: { state: string; error: string } | null;
  /** The parsed listing; null before the first capture was analysed. */
  listing: {
    status: string;
    error: string;
    /** Sanitised HTML (never trusted as stored), with the digest's marks and the user's skills. */
    description: string;
    /** The user's skills found in the ad, in profile order. */
    skills: string[];
    /** The terms the digest explains; `data-term` in the description is the index. */
    terms: AdTerm[];
    remoteType: string;
    employmentTypes: string[];
    contractTerm: string;
    salaryMin: number | null;
    salaryMax: number | null;
    salaryCurrency: string;
    parserVersion: number | null;
    llmModel: string;
    analysedAt: Date;
    /** The capture it was read from. */
    source: { capturedAt: Date; title: string; url: string } | null;
  } | null;
  snapshots: PageSnapshot[];
  contacts: PageContact[];
  /** The job's map position, once geocoded. */
  position: { lat: number; lon: number } | null;
  /** "company, location": the place the map and route links look for. */
  place: string;
  /** The place was already looked up (so without a position it was not found). */
  placeLookedUp: boolean;
  /** The user's home, for the map marker and route links. */
  home: { address: string; city: string; lat: number | null; lon: number | null };
  /** The profile's "Unterwegs mit" (empty when not chosen). */
  preferredMode: string;
  /** The stored travel time, and whether it still holds for today's home and job position. */
  commute: { minutes: number | null; mode: string; checkedAt: Date | null; current: boolean; estimate: EstimateState };
  /** "Das Wichtigste" (features/analysis/digest.ts). */
  digest: DigestSection;
  /** "Über <Firma>" (features/analysis/company.ts). */
  companyBrief: CompanySection;
}

const httpOnly = (url: string): string => (/^https?:\/\/[^/\s]/i.test(url) ? url : "");

/** The parser version from an analysis fingerprint (`v<version>:<snapshot id>`, features/jobs/analyze.ts). */
const parserVersion = (fingerprint: string): number | null => {
  const match = /^v(\d+):/.exec(fingerprint);
  return match ? Number(match[1]) : null;
};

const toNumber = (value: string | null): number | null => (value === null ? null : Number(value));

/**
 * The user's tags on their other jobs (newest job first, so the spelling shown is the latest one used), most used
 * first, compared ignoring case.
 */
function knownTags(others: string[], own: string[]): string[] {
  const mine = new Set(own.map((tag) => tag.toLowerCase()));
  const counts = new Map<string, number>();
  const names = new Map<string, string>();
  for (const tag of others) {
    const name = tag.trim();
    const key = name.toLowerCase();
    if (!key || mine.has(key)) continue;
    if (!names.has(key)) names.set(key, name);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.keys()]
    .sort((a, b) => counts.get(b)! - counts.get(a)! || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, KNOWN_TAGS)
    .map((key) => names.get(key)!);
}

/** The whole job page. Throws NotFoundError for a missing job or one of another user. */
export async function jobPage(ctx: Ctx, jobId: number): Promise<JobPage> {
  const rows = await jobPageRows(ctx, jobId);
  if (!rows) throw new NotFoundError();
  const row = rows.job;
  const analysis = rows.analysis;
  const snapshotRows = rows.snapshots;
  const source = analysis?.snapshotId
    ? snapshotRows.find((snapshot) => snapshot.id === analysis.snapshotId)
    : undefined;
  const profile = rows.profile;
  const summary = await summaries(
    ctx,
    analysis ? sanitizeDescription(analysis.description) : null,
    { skills: profile?.skills ?? [], aiParsing: profile?.aiParsing ?? true, archived: row.archivedAt !== null },
    rows.results,
  );
  const address = profile ? homeAddress(profile) : "";
  const home = {
    address,
    city: profile?.city ?? "",
    lat: profile?.lat ?? null,
    lon: profile?.lon ?? null,
  };

  return {
    id: row.id,
    title: row.title,
    company: row.company,
    location: row.location,
    url: row.url,
    host: hostOf(row.url),
    status: row.status,
    archived: row.archivedAt !== null,
    closed: step(row.status) === -1,
    step: step(row.status),
    reached: reached(row),
    progress: progressSteps(row).map(({ status, date }) => ({ status, date })),
    closedDate: row.closedDate,
    withdrawn: row.withdrawn,
    offerAcceptedDate: row.offerAcceptedDate,
    applicationDate: row.applicationDate,
    workMode: row.workMode,
    tags: row.tags,
    knownTags: knownTags(rows.otherTags, row.tags),
    interest: row.interest,
    listingUnavailable: row.listingUnavailableAt !== null,
    processing: rows.processing,
    import: rows.import ? { state: rows.import.state, error: rows.import.error } : null,
    listing: analysis
      ? {
          status: analysis.status,
          error: analysis.error,
          description: summary.description,
          skills: summary.skills,
          terms: summary.terms,
          remoteType: analysis.remoteType,
          employmentTypes: [
            ...new Set(
              analysis.employmentType
                .split(",")
                .map((value) => value.trim())
                .filter(Boolean),
            ),
          ],
          contractTerm: analysis.contractTerm,
          salaryMin: toNumber(analysis.salaryMin),
          salaryMax: toNumber(analysis.salaryMax),
          salaryCurrency: analysis.salaryCurrency,
          parserVersion: parserVersion(analysis.inputFingerprint),
          llmModel: analysis.llmModel,
          analysedAt: analysis.updatedAt,
          source: source
            ? { capturedAt: source.capturedAt, title: source.pageTitle, url: httpOnly(source.sourceUrl) }
            : null,
        }
      : null,
    snapshots: snapshotRows.map((snapshot, index) => ({
      changes: postingChanges(snapshotRows[index + 1]?.structuredData, snapshot.structuredData),
      id: snapshot.id,
      capturedAt: snapshot.capturedAt,
      title: snapshot.pageTitle,
      url: httpOnly(snapshot.sourceUrl),
      text: snapshot.rawText,
    })),
    contacts: rows.contacts.map(({ id, salutation, name, role, email, phone }) => ({
      id,
      salutation,
      name,
      role,
      email,
      phone,
    })),
    position: row.lat !== null && row.lon !== null ? { lat: row.lat, lon: row.lon } : null,
    place: jobPlace(row),
    placeLookedUp: jobPlace(row) !== "" && jobPlace(row) === row.geocodedFor,
    home,
    preferredMode: profile?.commuteMode ?? "",
    commute: {
      minutes: row.commuteMinutes,
      mode: row.commuteMode,
      checkedAt: row.commuteCheckedAt,
      current: commuteCurrent(row, { ...home, geocodedFor: profile?.geocodedFor ?? "" }),
      estimate: estimateState(row, { ...home, geocodedFor: profile?.geocodedFor ?? "" }, Boolean(env.orsApiKey)),
    },
    digest: summary.digest,
    companyBrief: summary.company,
  };
}

/**
 * Opening the page clears the job's unread marker, once (also for simultaneous first views). Not a change by the
 * user, so `updated_at` stays.
 */
export async function markViewed(ctx: Ctx, jobId: number): Promise<void> {
  await ctx.db
    .update(jobs)
    .set({ viewedAt: new Date(), updatedAt: sql`${jobs.updatedAt}` })
    .where(and(eq(jobs.id, jobId), eq(jobs.ownerId, ctx.user.id), isNull(jobs.viewedAt)));
}
