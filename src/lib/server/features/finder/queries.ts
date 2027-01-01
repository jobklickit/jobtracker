// Entdecken's page data: the open suggestions with their skill
// check, the dismissed ones, the search agents with their counts, and the last search.
import { and, asc, count, desc, eq, isNotNull, isNull } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { searchAgents, suggestions } from "../../db/schema/index.ts";
import { env } from "../../env.ts";
import { agentEnabled, listWatches, type AgentWatch } from "../../integrations/agent.ts";
import { berlinToday } from "../jobs/rules.ts";
import { commuteHome, currentCommute, suggestionHome } from "./commute.ts";
import { glanceState } from "./glance.ts";
import { profileSkills, suggestionCheck, type SuggestionCheck } from "./match.ts";
import {
  DISMISSED_SHOWN,
  chips,
  fromJobdata,
  handShown,
  type FinderQuery,
  type SearchFilter,
  type WatchNotify,
} from "./rules.ts";
import { finderProfile } from "./search.ts";

/** A suggestion as the finder lists it. */
export interface FinderJob {
  id: number;
  title: string;
  company: string;
  location: string;
  url: string;
  snippet: string;
  tags: string[];
  foundAt: Date;
  /** Why it was discarded. */
  reason: string;
  /** Why it fits, from the search agent's model (KI). */
  fit: string;
  /** The search agent's record that found it. */
  agent: number | null;
  postedAt: Date | null;
}

export interface Glance {
  role: string;
  points: string[];
}

/** An open suggestion: with the skill check, the commute estimate and "Auf einen Blick". */
export interface OpenSuggestion extends FinderJob {
  check: SuggestionCheck;
  /** Driving minutes from home, when estimated. */
  commute: number | null;
  /** A current estimate exists (or none is possible): the page does not ask for one. */
  commuteChecked: boolean;
  glance: Glance | null;
  /** "Anzeige zusammenfassen" was clicked and the worker is on it. */
  glancePending: boolean;
  /** Why the last summary failed (German, shown on the card); "" otherwise. */
  glanceError: string;
}

/** A saved search: running at the job agent, or paused (then it lives only in the app's record). */
export interface Watch {
  /** The agent's id; null while paused. */
  id: number | null;
  name: string;
  everyHours: number;
  brief: string;
  since: Date | null;
  lastRun: Date | null;
  /** Hits of the last run (MCP's get_suggestions reports it); null while paused or before the first run. */
  lastCount?: number | null;
  failed: boolean;
  /** It failed because the job database refuses its filters: only an edit helps, not waiting. */
  refused?: boolean;
  paused: boolean;
  /** When it was paused (MCP's get_suggestions reports it). */
  pausedAt?: Date | null;
  /** The search as chips, hand-set ones marked (attribute codes unlabelled: no catalogue request per load). */
  filters: SearchFilter[];
  /** The search on the job database's website. */
  url: string;
  /** The app's record (counts, settings, the search while paused). */
  agent: number | null;
  found: number;
  kept: number;
  /** Still to look at in the finder. */
  open: number;
  minFit: number;
  notify: WatchNotify;
  /** Its hand-set filters (with the commute), as the sheet edits them. */
  hand: FinderQuery;
}

/** The last search, kept on the profile: its chips and "weitere laden" after a reload. */
export interface LastSearch {
  wish: string;
  reason: string;
  filters: SearchFilter[];
  refineUrl: string;
  refused: string;
  matches: number;
  query: FinderQuery;
  offset: number | null;
  hand: FinderQuery;
  ai: boolean;
}

export interface FinderData {
  suggestions: OpenSuggestion[];
  dismissed: FinderJob[];
  dismissedCount: number;
  /** null: no job agent configured, or it can't be reached (the page still loads). */
  watches: Watch[] | null;
  /** E-mail is set up: the agent sheet offers "Benachrichtigen". */
  agentMail: boolean;
  /** "Ab <Ort>": set when a driving time can be estimated at all. */
  commuteHome: string | null;
  lastSearch: LastSearch | null;
  /** Berlin's today, for "vor 2 Tagen". */
  today: string;
}

const jobFields = {
  id: suggestions.id,
  title: suggestions.title,
  company: suggestions.company,
  location: suggestions.location,
  url: suggestions.url,
  snippet: suggestions.snippet,
  tags: suggestions.tags,
  foundAt: suggestions.foundAt,
  dismissReason: suggestions.dismissReason,
  fitReason: suggestions.fitReason,
  agentId: suggestions.agentId,
  postedAt: suggestions.postedAt,
};

type Row = Pick<typeof suggestions.$inferSelect, keyof typeof jobFields>;

function job(s: Row): FinderJob {
  return {
    id: s.id,
    title: s.title,
    company: s.company,
    location: s.location,
    url: s.url,
    snippet: s.snippet,
    tags: s.tags,
    foundAt: s.foundAt,
    reason: s.dismissReason,
    fit: s.fitReason,
    agent: s.agentId,
    postedAt: s.postedAt,
  };
}

const iso = (seconds: number | null | undefined) => (seconds ? new Date(seconds * 1000) : null);

function lastSearchOf(kept: Record<string, unknown>): LastSearch | null {
  if (!kept.query || typeof kept.query !== "object" || !Object.keys(kept.query).length) return null;
  return {
    wish: String(kept.wish ?? ""),
    reason: String(kept.reason ?? ""),
    filters: Array.isArray(kept.filters) ? (kept.filters as SearchFilter[]) : [],
    refineUrl: String(kept.refine_url ?? ""),
    refused: String(kept.refused ?? ""),
    matches: Number(kept.matches) || 0,
    query: kept.query as FinderQuery,
    offset: typeof kept.offset === "number" ? kept.offset : null,
    hand: (kept.hand as FinderQuery | undefined) ?? {},
    ai: Boolean(kept.ai),
  };
}

/**
 * The user's search agents, or null: no agent configured, or it can't be reached. Running ones come from the agent,
 * paused ones from their record; each with found, kept and open (still to review).
 */
export async function listAgents(ctx: Ctx): Promise<Watch[] | null> {
  if (!agentEnabled()) return null;
  let rows: AgentWatch[];
  try {
    rows = await listWatches(ctx.user.id);
  } catch (error) {
    console.warn(`Job agent unreachable (${(error as Error)?.name ?? "Error"})`);
    return null;
  }
  const records = await ctx.db
    .select()
    .from(searchAgents)
    .where(eq(searchAgents.ownerId, ctx.user.id))
    .orderBy(asc(searchAgents.id));
  const byWatch = new Map(records.filter((r) => r.watchId !== null).map((r) => [r.watchId!, r]));
  const waiting = await ctx.db
    .select({ agent: suggestions.agentId, n: count() })
    .from(suggestions)
    .where(and(eq(suggestions.ownerId, ctx.user.id), isNull(suggestions.dismissedAt), isNotNull(suggestions.agentId)))
    .groupBy(suggestions.agentId);
  const open = new Map(waiting.map((row) => [row.agent, row.n]));
  type AgentRecord = (typeof records)[number];
  const counts = (record: AgentRecord | undefined) =>
    record
      ? {
          agent: record.id,
          found: record.found,
          kept: record.kept,
          open: open.get(record.id) ?? 0,
          minFit: record.minFit,
          notify: record.notify as WatchNotify,
          hand: handShown(record),
        }
      : { agent: null, found: 0, kept: 0, open: 0, minFit: 0, notify: "app" as const, hand: {} };
  const search = (query: string, record: AgentRecord | undefined) => ({
    filters: chips(fromJobdata(query), {}, record ? handShown(record) : {}, false),
    url: `${env.publicSiteUrl}/?${query}`,
  });
  const shown: Watch[] = rows.map((w) => {
    const record = byWatch.get(w.id);
    return {
      id: w.id,
      name: w.name,
      everyHours: w.every_hours,
      brief: w.brief || "",
      since: record?.since ?? iso(w.created_at),
      lastRun: iso(w.last_run),
      lastCount: w.last_count ?? null,
      failed: Boolean(w.last_error),
      // The agent keeps Python's text of the error ("HTTP Error 422: …"); only the job database answers 422.
      refused: /^HTTP Error 422\b/.test(w.last_error ?? ""),
      paused: false,
      ...search(w.query, record),
      ...counts(record),
    };
  });
  for (const r of records)
    if (r.pausedAt !== null)
      shown.push({
        id: null,
        name: r.name,
        everyHours: r.everyHours,
        brief: r.brief,
        since: r.since,
        lastRun: null,
        lastCount: null,
        failed: false,
        paused: true,
        pausedAt: r.pausedAt,
        ...search(r.query, r),
        ...counts(r),
      });
  return shown;
}

/** Entdecken: everything the page shows. Open suggestions newest search first, within one in ranking order. */
export async function finderPage(ctx: Ctx): Promise<FinderData> {
  const mine = eq(suggestions.ownerId, ctx.user.id);
  const [open, dismissed, [total], profile, watches, home] = await Promise.all([
    ctx.db
      .select({
        ...jobFields,
        adText: suggestions.adText,
        glance: suggestions.glance,
        commuteMinutes: suggestions.commuteMinutes,
        commuteFrom: suggestions.commuteFrom,
        commuteCheckedAt: suggestions.commuteCheckedAt,
      })
      .from(suggestions)
      .where(and(mine, isNull(suggestions.dismissedAt)))
      .orderBy(desc(suggestions.foundAt), asc(suggestions.id)),
    ctx.db
      .select(jobFields)
      .from(suggestions)
      .where(and(mine, isNotNull(suggestions.dismissedAt)))
      .orderBy(desc(suggestions.dismissedAt), asc(suggestions.id))
      .limit(DISMISSED_SHOWN),
    ctx.db
      .select({ n: count() })
      .from(suggestions)
      .where(and(mine, isNotNull(suggestions.dismissedAt))),
    finderProfile(ctx.db, ctx.user.id),
    listAgents(ctx),
    suggestionHome(ctx.db, ctx.user.id),
  ]);
  const skills = profileSkills(profile.skills);
  const now = new Date();
  return {
    suggestions: open.map((s) => {
      const commute = currentCommute(s, home, now);
      const glance = glanceState(s.glance, now.getTime());
      return {
        ...job(s),
        check: suggestionCheck(profile, { title: s.title, snippet: s.snippet, adText: s.adText }, skills),
        commute: commute.minutes,
        commuteChecked: commute.checked,
        glance: glance.glance,
        glancePending: glance.pending,
        glanceError: glance.error,
      };
    }),
    dismissed: dismissed.map(job),
    dismissedCount: total?.n ?? 0,
    watches,
    agentMail: env.mailReady,
    commuteHome: commuteHome(home),
    lastSearch: lastSearchOf(profile.finderSearch),
    today: berlinToday(),
  };
}
