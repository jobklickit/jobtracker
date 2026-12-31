// The workspace assistant's evidence rules without I/O: ranking by the question's words, the
// paged context, and the bounded excerpt the model reads with its coverage account. Lengths count characters as
// Python does (code points), so the budgets cut where the old code cut.
import { casefold } from "../finder/match.ts";

export const MAX_CONTEXT_CHARS = 90_000;
export const MAX_RECORD_CHARS = 12_000;
export const MAX_PAGE_SIZE = 100;
export const EXCERPT_MARK = " [Auszug gekürzt]";

/** Without a question, the applicant and interview reflections come first. */
export const EVIDENCE_PRIORITY: Record<string, number> = {
  profile: 0,
  interview_session: 1,
  note: 2,
  interview_item: 3,
  feedback: 4,
  listing_feedback: 5,
  experience: 6,
  education: 6,
  action: 7,
  document: 8,
  analysis: 9,
  snapshot: 10,
  job: 11,
  contact: 12,
  document_version: 13,
};
const priority = (kind: string) => EVIDENCE_PRIORITY[kind] ?? 20;

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** One saved thing the assistant may cite: `<kind>:<id>`, its job, a German label and its page in the app. */
export interface EvidenceRecord {
  id: string;
  kind: string;
  job_id: string | null;
  label: string;
  url: string;
  data: Record<string, Json>;
}

/** A job as the overview lists it (`job:<id>`). */
export type JobSummary = Record<string, Json> & { id: string };

const SURROGATE = /[\ud800-\udfff]/;

/** Python's `len()` of a string: code points. */
export function pyLen(text: string): number {
  return SURROGATE.test(text) ? Array.from(text).length : text.length;
}

/** Python's `text[:n]`. */
function pySlice(text: string, n: number): string {
  return SURROGATE.test(text) ? Array.from(text).slice(0, n).join("") : text.slice(0, n);
}

/** Compact JSON. */
export const compact = (value: unknown) => JSON.stringify(value);

/** The question's words: two or more letters or digits, case-folded. */
export function terms(query: string): Set<string> {
  return new Set(casefold(query).match(/[\p{L}\p{N}_]{2,}/gu) ?? []);
}

/**
 * Records by relevance to `query`: hits in the record (twice) plus hits in its job, then the kind's priority, then
 * the stable order. Without words the order stays.
 */
export function rank(records: EvidenceRecord[], query: string): EvidenceRecord[] {
  const words = [...terms(query)];
  if (!words.length) return records;
  const jobHits = new Map<string | null, number>();
  const scored = records.map((record, position) => {
    const text = casefold(compact(record.data));
    const hits = words.filter((word) => text.includes(word)).length;
    if (record.kind === "job") jobHits.set(record.job_id, hits);
    return { record, hits, position };
  });
  const score = (row: (typeof scored)[number]) => row.hits * 2 + (jobHits.get(row.record.job_id) ?? 0);
  return scored
    .sort((a, b) => score(b) - score(a) || priority(a.record.kind) - priority(b.record.kind) || a.position - b.position)
    .map((row) => row.record);
}

export interface Coverage {
  jobs_total: number;
  records_total: number;
  records_included: number;
  paginated: boolean;
  truncated: false;
  cv_original_included: false;
  note: string;
}

export interface ContextPage {
  jobs: JobSummary[];
  total_jobs: number;
  profile: Record<string, Json> | null;
  records: EvidenceRecord[];
  total: number;
  offset: number;
  limit: number;
  next_offset: number | null;
  coverage: Coverage;
}

/**
 * One page of all evidence; `query` puts matching records first without hiding the rest.
 * Nothing is shortened here; only the model's prompt is bounded.
 */
export function contextPage(
  evidence: { jobs: JobSummary[]; records: EvidenceRecord[]; profile: Record<string, Json> | null },
  { query = "", offset = 0, limit = 20 }: { query?: string; offset?: number; limit?: number },
): ContextPage {
  const from = Math.max(0, Math.trunc(offset));
  const size = Math.max(1, Math.min(MAX_PAGE_SIZE, Math.trunc(limit)));
  const ranked = rank(evidence.records, query);
  const page = ranked.slice(from, from + size);
  const total = ranked.length;
  const end = from + page.length;
  return {
    jobs: evidence.jobs,
    total_jobs: evidence.jobs.length,
    profile: evidence.profile,
    records: page,
    total,
    offset: from,
    limit: size,
    next_offset: end < total ? end : null,
    coverage: {
      jobs_total: evidence.jobs.length,
      records_total: total,
      records_included: page.length,
      paginated: end < total || from > 0,
      truncated: false,
      cv_original_included: false,
      note:
        "Weitere Datensätze über next_offset laden. Hochgeladene CV-Dateien selbst werden " +
        "nicht gelesen; gespeicherte Profilangaben sind enthalten.",
    },
  };
}

/** Keeps the JSON structure and shortens long strings to `allowance` characters, marking each cut. */
export function excerpt<T>(value: T, allowance: number, state: { cut: boolean }): T {
  if (typeof value === "string") {
    if (pyLen(value) > allowance) {
      state.cut = true;
      return (pySlice(value, allowance) + EXCERPT_MARK) as T;
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => excerpt(item, allowance, state)) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, excerpt(item, allowance, state)])) as T;
  return value;
}

export interface BoundedContext {
  current_date: string;
  jobs: Record<string, Json>[];
  records: (EvidenceRecord & { truncated: boolean })[];
  coverage: {
    jobs_total: number;
    jobs_included: number;
    records_total: number;
    records_included: number;
    records_omitted: number;
    records_excerpted: number;
    summaries_excerpted: number;
    truncated: boolean;
    cv_original_included: false;
    note: string;
  };
}

/**
 * What the model reads: job summaries first within half the budget (strings cut to 160),
 * then the ranked records, each cut until it fits. Returns the context and the ids the model may cite.
 */
export function boundedContext(
  jobs: JobSummary[],
  records: EvidenceRecord[],
  query: string,
  today: string,
  maxChars = MAX_CONTEXT_CHARS,
): { context: BoundedContext; allowed: Set<string> } {
  const context: Omit<BoundedContext, "coverage"> & { coverage: BoundedContext["coverage"] | object } = {
    current_date: today,
    jobs: [],
    records: [],
    coverage: {},
  };
  const summaryBudget = Math.floor(maxChars / 2);
  let summariesExcerpted = 0;
  // The JSON list of the summaries so far: "[" + items joined by "," + "]".
  let listLength = 2;
  for (const job of jobs) {
    const state = { cut: false };
    const summary = excerpt(Object.fromEntries(Object.entries(job).filter(([key]) => key !== "url")), 160, state);
    const itemLength = pyLen(compact(summary));
    const candidate = listLength + itemLength + (context.jobs.length ? 1 : 0);
    if (candidate > summaryBudget) break;
    context.jobs.push(summary);
    listLength = candidate;
    if (state.cut) summariesExcerpted += 1;
  }
  const truncatedIds: string[] = [];
  const allowed = new Set<string>();
  let ranked = rank(records, query);
  if (!terms(query).size) ranked = ranked.toSorted((a, b) => priority(a.kind) - priority(b.kind));
  let used = pyLen(compact(context));
  for (const record of ranked) {
    const remaining = maxChars - 2000 - used;
    if (remaining < 500) break;
    let allowance = Math.min(MAX_RECORD_CHARS, remaining);
    while (allowance >= 200) {
      const state = { cut: false };
      const cut = { ...excerpt(record, allowance, state), truncated: state.cut };
      const size = pyLen(compact(cut)) + 1;
      if (size <= Math.min(MAX_RECORD_CHARS, remaining)) {
        context.records.push(cut);
        used += size;
        allowed.add(record.id);
        if (state.cut) truncatedIds.push(record.id);
        break;
      }
      allowance = Math.floor(allowance / 2);
    }
  }
  // Job summaries are evidence too; allow citations to any included overview entry.
  for (const job of context.jobs) allowed.add(String(job.id));
  const omitted = records.length - context.records.length;
  context.coverage = {
    jobs_total: jobs.length,
    jobs_included: context.jobs.length,
    records_total: records.length,
    records_included: context.records.length,
    records_omitted: omitted,
    records_excerpted: truncatedIds.length,
    summaries_excerpted: summariesExcerpted,
    truncated: Boolean(omitted || truncatedIds.length || summariesExcerpted || jobs.length !== context.jobs.length),
    cv_original_included: false,
    note:
      `${context.jobs.length} von ${jobs.length} Stellen auf Start; ` +
      `${context.records.length} von ${records.length} Datensätzen berücksichtigt, ` +
      `${truncatedIds.length} als gekürzte Auszüge. ` +
      `${summariesExcerpted} Stellenüberschriften gekürzt. CV-Originaldateien werden nicht gelesen.`,
  };
  return { context: context as BoundedContext, allowed };
}

/** A site-relative link (old: path, query and fragment of the record's URL). */
export function sitePath(url: string): string {
  const parsed = new URL(url);
  return parsed.pathname + parsed.search + parsed.hash;
}
