// Searching the job database: the
// AI or the user's words become a search, its hits become suggestions, the last search is kept on the profile.
import { and, asc, desc, eq, isNotNull, ne, sql } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import type { Db } from "../../db/client.ts";
import { educations, experiences, jobs, profiles, searchAgents, suggestions } from "../../db/schema/index.ts";
import { ValidationError } from "../../errors.ts";
import type { Tx } from "../../idempotency.ts";
import { NoAiError } from "../../ai/client.ts";
import { ConfigError } from "../../ai/config.ts";
import { HttpError } from "../../integrations/http.ts";
import * as jobdata from "../../integrations/jobdata.ts";
import { env } from "../../env.ts";
import { normalizeUrl } from "../jobs/urls.ts";
import { jobQuery } from "./job-query.ts";
import { excludedTerms, profileSkills, skillShare, suggestionCheck, type Profile } from "./match.ts";
import {
  BadHit,
  chips,
  fromJobdata,
  HITS_PER_SEARCH,
  JOBDATA_PAGE,
  jobdataParams,
  jobdataUrl,
  jobTags,
  MORE_PAGES,
  PLACE_FIELDS,
  postedAt,
  REASONS_FOR_AI,
  toFilters,
  handOk,
  withHand,
  type FinderQuery,
  type SearchFilter,
} from "./rules.ts";

/** What the finder reads from the profile. */
export interface FinderProfile extends Profile {
  city: string;
  aiMatching: boolean;
  maxCommuteMinutes: number | null;
  commuteMode: string;
  searchRadiusKm: number | null;
  workModePreference: string;
  searchNotes: string;
  finderSearch: Record<string, unknown>;
}

const NO_PROFILE: FinderProfile = {
  skills: [],
  wantedJobTypes: [],
  wantedFields: [],
  excludedKeywords: [],
  city: "",
  aiMatching: true,
  maxCommuteMinutes: null,
  commuteMode: "",
  searchRadiusKm: null,
  workModePreference: "",
  searchNotes: "",
  finderSearch: {},
};

/** The profile's finder fields; a user without a profile row gets the defaults. */
export async function finderProfile(db: Db | Tx, userId: number): Promise<FinderProfile> {
  const [row] = await db
    .select({
      skills: profiles.skills,
      wantedJobTypes: profiles.wantedJobTypes,
      wantedFields: profiles.wantedFields,
      excludedKeywords: profiles.excludedKeywords,
      city: profiles.city,
      aiMatching: profiles.aiMatching,
      maxCommuteMinutes: profiles.maxCommuteMinutes,
      commuteMode: profiles.commuteMode,
      searchRadiusKm: profiles.searchRadiusKm,
      workModePreference: profiles.workModePreference,
      searchNotes: profiles.searchNotes,
      finderSearch: profiles.finderSearch,
    })
    .from(profiles)
    .where(eq(profiles.userId, userId));
  return row ?? NO_PROFILE;
}

const COMMUTE_MODE_LABELS: Record<string, string> = { transit: "ÖPNV", bike: "Fahrrad", car: "Auto", walk: "Zu Fuß" };
const WORK_MODE_LABELS: Record<string, string> = {
  hybrid: "Hybrid bevorzugt",
  remote: "Nur Remote",
  onsite: "Vor Ort",
};

const collapse = (text: string) => text.split(/\s+/).filter(Boolean).join(" ");
/** "2024-03-01" → "03/2024". */
const month = (day: string) => `${day.slice(5, 7)}/${day.slice(0, 4)}`;
/** Python's `str.strip(" ,:")`. */
const stripPunct = (text: string) => text.replace(/^[ ,:]+|[ ,:]+$/g, "");

/** Old `profile_entries`: the applicant's own material as labelled plain-text blocks, without the CV. */
async function profileEntries(db: Db | Tx, userId: number, skills: string[]): Promise<Record<string, string>> {
  const blocks: Record<string, string> = {};
  if (skills.length) blocks.skills = skills.join(", ");
  const [profile] = await db.select({ id: profiles.id }).from(profiles).where(eq(profiles.userId, userId));
  if (profile) {
    const exp = await db
      .select()
      .from(experiences)
      .where(eq(experiences.profileId, profile.id))
      .orderBy(desc(experiences.start), asc(experiences.id));
    for (const e of exp) {
      const until = e.end ? month(e.end) : "heute";
      blocks[`experience-${e.id}`] =
        `${e.title}, ${e.company} (${month(e.start)} bis ${until}): ${e.description}`.trim();
    }
    const edu = await db
      .select()
      .from(educations)
      .where(eq(educations.profileId, profile.id))
      .orderBy(sql`${educations.end} desc nulls first`, sql`${educations.start} desc nulls last`, asc(educations.id));
    for (const e of edu) blocks[`education-${e.id}`] = stripPunct(`${e.degree}, ${e.institution}: ${e.description}`);
  }
  return Object.fromEntries(Object.entries(blocks).map(([label, text]) => [label, collapse(text)]));
}

/** Old `search_material`: search wishes, only for job discovery (never evidence of skills or education). */
function searchMaterial(profile: FinderProfile): Record<string, string> {
  const material: Record<string, string> = {};
  for (const [label, values] of [
    ["wanted-job-types", profile.wantedJobTypes],
    ["wanted-fields", profile.wantedFields],
    ["avoid", profile.excludedKeywords],
  ] as const)
    if (values.length) material[label] = values.join(", ");
  if (profile.maxCommuteMinutes)
    material["max-commute"] =
      `${profile.maxCommuteMinutes} Minuten` +
      (profile.commuteMode ? ` (${COMMUTE_MODE_LABELS[profile.commuteMode] ?? profile.commuteMode})` : "");
  if (profile.searchRadiusKm && profile.city) material.radius = `${profile.searchRadiusKm} km um ${profile.city}`;
  if (profile.workModePreference)
    material["work-mode"] = WORK_MODE_LABELS[profile.workModePreference] ?? profile.workModePreference;
  if (profile.searchNotes) material["search-notes"] = profile.searchNotes;
  return material;
}

/** What an AI may know about the user's search: entries, wishes and the city (also the job agent's `material`). */
export async function searchProfileMaterial(
  db: Db | Tx,
  userId: number,
  profile: FinderProfile,
): Promise<Record<string, string>> {
  return { ...(await profileEntries(db, userId, profile.skills)), ...searchMaterial(profile), city: profile.city };
}

/** The latest dismissed jobs that have a reason, one line each, for the AI to steer the next search away from them. */
export async function notWanted(db: Db | Tx, userId: number): Promise<string> {
  const rows = await db
    .select({
      title: suggestions.title,
      company: suggestions.company,
      location: suggestions.location,
      reason: suggestions.dismissReason,
    })
    .from(suggestions)
    .where(and(eq(suggestions.ownerId, userId), isNotNull(suggestions.dismissedAt), ne(suggestions.dismissReason, "")))
    .orderBy(desc(suggestions.dismissedAt), asc(suggestions.id))
    .limit(REASONS_FOR_AI);
  return rows.map((s) => `- ${s.title} (${s.company}, ${s.location}): ${s.reason}`).join("\n");
}

export interface SearchInfo {
  reason: string;
  question: string;
  /** The AI built it; null: a filters-only search (the kept one's flag applies). */
  ai: boolean | null;
}

export const NO_AI = "Gerade ist keine KI verfügbar.";
export const NEEDS_WORDS = "Beschreibe, was du suchst. Ohne KI-Zugang braucht die Suche einen Suchtext.";
export const WITHOUT_AI_REASON = "Ohne KI-Zugang: dein Text wird direkt gesucht, rund um den Ort aus deinem Profil.";

const catalogLabels = (catalog: jobdata.Attribute[]) => Object.fromEntries(catalog.map((a) => [a.code, a.label]));

/**
 * The job-database filters from the wish and the profile. Without AI the wish itself is the query (`ai` false),
 * unless `needAi` (the explicit KI action): then the user learns why there was no AI. Refusals are ValidationErrors
 * on `__all__`.
 */
export async function buildQuery(
  ctx: Ctx,
  wish: string,
  needAi = false,
): Promise<{ query: FinderQuery; info: SearchInfo; labels: Record<string, string> }> {
  const [profile, catalog] = await Promise.all([finderProfile(ctx.db, ctx.user.id), jobdata.attributes()]);
  let raw: FinderQuery;
  let ai: boolean;
  try {
    const [material, rejected] = await Promise.all([
      searchProfileMaterial(ctx.db, ctx.user.id, profile),
      notWanted(ctx.db, ctx.user.id),
    ]);
    if (rejected) material["not-wanted"] = rejected;
    raw = { ...(await jobQuery(ctx, wish, material, catalog)) };
    ai = true;
  } catch (error) {
    if (!(error instanceof NoAiError || error instanceof ConfigError)) throw error;
    if (needAi) throw ValidationError.of("__all__", error.message || NO_AI);
    if (!wish) throw ValidationError.of("__all__", NEEDS_WORDS);
    raw = { q: wish.slice(0, 300), location: profile.city, reason: WITHOUT_AI_REASON };
    ai = false;
  }
  const info: SearchInfo = { reason: String(raw.reason ?? ""), question: String(raw.question || "").trim(), ai };
  delete raw.reason;
  delete raw.question;
  const labels = catalogLabels(catalog);
  const filtered = toFilters(raw, new Set(Object.keys(labels)));
  // Exclusions are applied in code, not left to the AI, and title-only like everywhere else in the app.
  const query = {
    ...filtered,
    excluded_text: excludedTerms(profile, (filtered.excluded_text as string[] | undefined) ?? []),
    text_scope: "title",
  };
  return { query, info, labels };
}

export interface Stored {
  created: number;
  known: number;
  /** How many of the hits were looked at. */
  read: number;
}

/** An http(s) URL check: crawled data, only such links ever reach an href. */
export function isWebUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048 || /\s/.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname;
  return (
    host === "localhost" ||
    /^\[?[0-9a-f:.]+\]?$/i.test(host) ||
    /\.(?!-)(?:[\p{L}\d-]{2,63}|xn--[a-z0-9]{1,59})\.?$/iu.test(host)
  );
}

/** Python's `uuid.UUID(value)`: the canonical form, or null. */
function uuidOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const hex = value
    .replace("urn:", "")
    .replace("uuid:", "")
    .replace(/^\{+|\}+$/g, "")
    .replaceAll("-", "");
  if (!/^[0-9a-f]{32}$/i.test(hex)) return null;
  const h = hex.toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function text(hit: Record<string, unknown>, key: string): string {
  const value = hit[key];
  if (typeof value !== "string") throw new BadHit(key);
  return value;
}

export interface StoreOptions {
  /** The search agent whose run found them: counted as found, its own Passung and hand-set filters apply. */
  agent?: { id: number; minFit: number; hand: FinderQuery } | null;
  /** Reading stops at this many new ones (default HITS_PER_SEARCH). */
  limit?: number;
  /** Of 8: hits whose share of named skills is lower are not kept (a hit naming none passes). */
  minFit?: number;
}

/**
 * The job database's hits → suggestions, in ranking order until `limit` new ones exist. Saved jobs and known
 * suggestions (open or dismissed) are skipped, so a search agent can send the same top hits on every run. A hit the
 * old code could not have read throws BadHit. Run it in a transaction when all or nothing must be stored.
 */
export async function storeRanked(
  db: Db | Tx,
  userId: number,
  hits: Record<string, unknown>[],
  { agent = null, limit = HITS_PER_SEARCH, minFit: userMinFit = 0 }: StoreOptions = {},
): Promise<Stored> {
  const savedRows = await db.select({ url: jobs.canonicalUrl }).from(jobs).where(eq(jobs.ownerId, userId));
  const saved = new Set(savedRows.map((row) => row.url));
  const minFit = agent ? agent.minFit : userMinFit || 0;
  const hand = agent ? agent.hand : {};
  const profile = minFit ? await finderProfile(db, userId) : null;
  const skills = profile ? profileSkills(profile.skills) : undefined;
  let created = 0;
  let known = 0;
  let read = 0;
  const now = new Date();
  // A conflict consumes a hit but leaves a slot open. Never inspect a later
  // hit until we know the current batch cannot fill the requested page.
  const pending: (typeof suggestions.$inferInsert)[] = [];
  async function flush() {
    if (!pending.length) return;
    const inserted = await db
      .insert(suggestions)
      .values(pending)
      .onConflictDoNothing({ target: [suggestions.ownerId, suggestions.jobdataId] })
      .returning({ id: suggestions.id });
    created += inserted.length;
    known += pending.length - inserted.length;
    pending.length = 0;
  }
  for (const hit of hits) {
    if (created >= limit) break;
    read += 1;
    if (!("canonical_url" in hit)) throw new BadHit("canonical_url");
    const url = hit.canonical_url;
    if (!isWebUrl(url)) continue;
    if (saved.has(normalizeUrl(url))) {
      known += 1;
      continue;
    }
    if (!handOk(hit, hand)) continue;
    if (profile) {
      const check = suggestionCheck(
        profile,
        {
          title: typeof hit.title === "string" ? hit.title : "",
          snippet: typeof hit.snippet === "string" ? hit.snippet : "",
          adText: "",
        },
        skills,
      );
      if (skillShare(check, 1) < minFit / 8) continue;
    }
    const jobdataId = uuidOf(hit.id);
    if (!jobdataId) throw new BadHit("id");
    const values = {
      ownerId: userId,
      jobdataId,
      title: text(hit, "title").slice(0, 500),
      company: text(hit, "company_name").slice(0, 300),
      location: text(hit, "location_text").slice(0, 300),
      url,
      snippet: text(hit, "snippet"),
      tags: jobTags(hit),
      // The job agent's model says why it fits.
      fitReason: String(hit.fit_reason || "").slice(0, 500),
      foundAt: now,
      postedAt: postedAt(hit),
      agentId: agent?.id ?? null,
    };
    pending.push(values);
    if (pending.length >= limit - created) await flush();
  }
  await flush();
  if (agent && created)
    await db
      .update(searchAgents)
      .set({ found: sql`${searchAgents.found} + ${created}` })
      .where(eq(searchAgents.id, agent.id));
  return { created, known, read };
}

/** A search as sent to the job database and why. */
export interface SentSearch {
  reason: string;
  filters: SearchFilter[];
  refineUrl: string;
  /** The job database's reason for a refused filter, ≤300 characters. */
  refused: string;
  /** Candidates the job database counts. */
  matches: number;
  /** As sent, the hand-set filters included. */
  query: FinderQuery;
  hand: FinderQuery;
  ai: boolean | null;
  /** The AI's one open yes/no point (fresh searches only). */
  question: string;
  /** Ranking position where "Weitere laden" goes on. */
  offset: number;
  hints: string[];
}

export interface SearchResult extends SentSearch {
  created: number;
  known: number;
}

/** Where a refusal came from, logged by key only: the values are the user's words. */
function refusalDetail(error: HttpError): string {
  try {
    const detail = (JSON.parse(error.body) as { detail?: unknown }).detail ?? "";
    return (typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 300);
  } catch {
    return "";
  }
}

/**
 * Runs a search and stores its new hits. `filters`: a job-database query string run as it is (no AI); else the
 * query is built from `wish`. `hand`: the hand-set filters on top. `store` false only counts (Suchwünsche' count).
 */
export async function runSearch(
  ctx: Ctx,
  {
    wish = "",
    filters = null,
    needAi = false,
    hand = {},
    store = true,
  }: { wish?: string; filters?: string | null; needAi?: boolean; hand?: FinderQuery; store?: boolean },
): Promise<SearchResult> {
  let query: FinderQuery;
  let info: SearchInfo;
  let labels: Record<string, string>;
  if (filters === null) ({ query, info, labels } = await buildQuery(ctx, wish, needAi));
  else {
    query = fromJobdata(filters);
    info = { reason: "", question: "", ai: null };
    labels = catalogLabels(await jobdata.attributes());
  }
  const profile = await finderProfile(ctx.db, ctx.user.id);
  query = withHand(query, hand, profile.city);
  // A filter the job database refuses (422, mostly a place it can't pin down) costs as little as possible: first
  // only the places go, then everything but the words and the hand-set filters.
  const kept = ["q", "excluded_text", "text_scope", ...Object.keys(hand).filter((k) => !PLACE_FIELDS.has(k))];
  const attempts = [
    query,
    Object.fromEntries(Object.entries(query).filter(([k]) => !PLACE_FIELDS.has(k))),
    Object.fromEntries(kept.filter((k) => k in query).map((k) => [k, query[k]])),
  ];
  let refused = "";
  let answer: jobdata.SearchAnswer | undefined;
  for (const [number, attempt] of attempts.entries()) {
    try {
      answer = await jobdata.search(attempt);
      query = attempt;
      break;
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 422 || number === attempts.length - 1) throw error;
      refused ||= refusalDetail(error);
      console.warn(`jobdata refused filters ${JSON.stringify(Object.keys(attempt).sort())}`);
    }
  }
  const hits = answer!.results;
  const stored = store
    ? await ctx.db.transaction((tx) => storeRanked(tx, ctx.user.id, hits, { minFit: Number(hand.min_fit) || 0 }))
    : { created: 0, known: 0, read: 0 };
  const matches = answer!.candidate_count;
  return {
    created: stored.created,
    known: stored.known,
    matches,
    ...info,
    filters: chips(query, labels, hand),
    refineUrl: jobdataUrl(env.publicSiteUrl, query),
    refused,
    query,
    hand,
    hints: answer!.hints ?? [],
    offset: stored.read < hits.length ? stored.read : answer!.has_more ? JOBDATA_PAGE : matches,
  };
}

/**
 * "Weitere laden": the next HITS_PER_SEARCH new hits of a search from ranking position `offset` on, reading at most
 * MORE_PAGES pages of the job database.
 */
export async function loadMore(
  ctx: Ctx,
  rawQuery: FinderQuery,
  start: number,
): Promise<{ created: number; known: number; offset: number; matches: number }> {
  const query = jobdataParams(rawQuery);
  const kept = (await finderProfile(ctx.db, ctx.user.id)).finderSearch;
  const minFit = Number((kept.hand as FinderQuery | undefined)?.min_fit) || 0;
  let created = 0;
  let known = 0;
  let matches = 0;
  let offset = start;
  for (let i = 0; i < MORE_PAGES; i += 1) {
    const page = Math.floor(offset / JOBDATA_PAGE) + 1;
    const from = offset % JOBDATA_PAGE;
    if (page > 1000) break; // the job database's last page
    const answer = await jobdata.search({ ...query, page });
    matches = answer.candidate_count;
    const hits = answer.results.slice(from);
    const stored = await ctx.db.transaction((tx) =>
      storeRanked(tx, ctx.user.id, hits, { limit: HITS_PER_SEARCH - created, minFit }),
    );
    created += stored.created;
    known += stored.known;
    if (stored.read < hits.length) {
      // Enough new ones: the rest of this page waits for the next click.
      offset += stored.read;
      break;
    }
    offset = page * JOBDATA_PAGE;
    if (!answer.has_more) {
      offset = Math.max(offset, matches);
      break;
    }
  }
  return { created, known, offset, matches };
}

/** The keys of a search kept on the profile, as stored there. */
const KEPT = ["reason", "filters", "refine_url", "refused", "matches", "query", "offset", "hand", "ai"] as const;

/** A kept search as stored on the profile (the old app's keys). */
export type StoredSearch = Record<string, unknown>;

export function storedSearch(result: SentSearch): StoredSearch {
  const all: StoredSearch = {
    reason: result.reason,
    filters: result.filters,
    refine_url: result.refineUrl,
    refused: result.refused,
    matches: result.matches,
    query: result.query,
    offset: result.offset,
    hand: result.hand,
    ai: result.ai,
  };
  return Object.fromEntries(KEPT.map((key) => [key, all[key]]));
}

async function saveFinderSearch(db: Db, userId: number, value: StoredSearch): Promise<void> {
  await db
    .insert(profiles)
    .values({ userId, finderSearch: value })
    .onConflictDoUpdate({ target: profiles.userId, set: { finderSearch: value } });
}

/** Keeps a new search on the profile with the user's words; `wish` null keeps the words of the one before (a chip
 *  changed on the page sends only the filters), and a filters-only search keeps the AI flag. */
export async function rememberSearch(ctx: Ctx, result: SentSearch, wish: string | null): Promise<StoredSearch> {
  const kept = (await finderProfile(ctx.db, ctx.user.id)).finderSearch;
  const ai = result.ai === null ? (kept.ai ?? false) : result.ai;
  const value = { ...storedSearch(result), wish: wish ?? kept.wish ?? "", ai };
  await saveFinderSearch(ctx.db, ctx.user.id, value);
  return value;
}

/** Moves the kept search on ("weitere laden"), only if `query` is that one (not an older tab's). */
export async function advanceSearch(ctx: Ctx, query: FinderQuery, changes: { offset: number; matches: number }) {
  const kept = (await finderProfile(ctx.db, ctx.user.id)).finderSearch;
  if (!kept.query || !sameJson(kept.query, query)) return;
  await saveFinderSearch(ctx.db, ctx.user.id, { ...kept, ...changes });
}

/** Python's `==` on JSON values: dicts regardless of key order. */
function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b))
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return (
      ka.length === kb.length &&
      ka.every((k) => k in b && sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
    );
  }
  return a === b;
}
