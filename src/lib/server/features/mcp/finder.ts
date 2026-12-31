// The MCP tools on new jobs: one job-database
// search with the server's key, what the search agents found, and saving a search as an agent. The finder's own code
// does the work (features/finder); this shapes arguments and results as the old tools did. New: find_jobs remembers
// the listings it showed (offered_listings), so save_job and read_listing load only links the user got from the app
// (`offered`). read_listing (not in the old app) fetches the ad inside the request: its answer is the ad.
import { and, asc, count, desc, eq, gte, isNull, lt, sql } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { jobs, offeredListings, suggestions } from "../../db/schema/index.ts";
import { env } from "../../env.ts";
import { overLimit } from "../../http/rate-limit.ts";
import { HttpError, pyUrlencode } from "../../integrations/http.ts";
import { search as jobdataSearch } from "../../integrations/jobdata.ts";
import { ValidationError } from "../../errors.ts";
import { isoDate, ToolError, utcDay } from "../api/tools.ts";
import { listAgents, type Watch } from "../finder/queries.ts";
import { AGENT_DOWN, every, fromJobdata, jobdataUrl, jobTags, type FinderQuery } from "../finder/rules.ts";
import { watchCommand } from "../finder/watches.ts";
import { FetchError, fetchPage, ListingUnavailable } from "../jobs/fetching.ts";
import { parse, plainText } from "../jobs/parser.ts";
import { fetchSettings } from "../jobs/tasks.ts";
import { normalizeUrl } from "../jobs/urls.ts";
import { pyIsoOrNull } from "./json.ts";
import { pageNumber, terms, type Args } from "./args.ts";

/** Every user's find_jobs goes out with the one JOBDATA_API_KEY, whose budget is per minute too. */
export const FINDS_PER_MINUTE = 10;

/** Ads one user may have read_listing load in a minute: the hits of a search, not a crawl. */
export const READS_PER_MINUTE = 20;
const AD_TEXT = 20_000;

/** How long a listing find_jobs showed counts as one the user got from the app. */
export const OFFER_DAYS = 30;

/** Remembers the listings find_jobs showed `ctx.user` (canonical URLs) and forgets their expired ones. */
async function rememberOffers(ctx: Ctx, urls: string[]) {
  const cutoff = new Date(Date.now() - OFFER_DAYS * 86_400_000);
  await ctx.db
    .delete(offeredListings)
    .where(and(eq(offeredListings.ownerId, ctx.user.id), lt(offeredListings.offeredAt, cutoff)));
  const unique = [...new Set(urls.filter((url) => url && url.length <= 2000))];
  if (!unique.length) return;
  await ctx.db
    .insert(offeredListings)
    .values(unique.map((canonicalUrl) => ({ ownerId: ctx.user.id, canonicalUrl })))
    .onConflictDoUpdate({
      target: [offeredListings.ownerId, offeredListings.canonicalUrl],
      set: { offeredAt: sql`now()` },
    });
}

/**
 * Whether the user got `url` from the app: find_jobs showed it within OFFER_DAYS, or a search agent suggested it.
 * Only such links are fetched when an assistant saves them; anything else may come from a prompt injection.
 */
export async function offered(ctx: Ctx, url: string): Promise<boolean> {
  const canonical = normalizeUrl(url);
  const cutoff = new Date(Date.now() - OFFER_DAYS * 86_400_000);
  const [shown] = await ctx.db
    .select({ id: offeredListings.id })
    .from(offeredListings)
    .where(
      and(
        eq(offeredListings.ownerId, ctx.user.id),
        eq(offeredListings.canonicalUrl, canonical),
        gte(offeredListings.offeredAt, cutoff),
      ),
    )
    .limit(1);
  if (shown) return true;
  const suggested = await ctx.db
    .select({ url: suggestions.url })
    .from(suggestions)
    .where(and(eq(suggestions.ownerId, ctx.user.id), sql`${suggestions.url} <> ''`));
  return suggested.some((s) => normalizeUrl(s.url) === canonical);
}

/** Python's `text[:n]` (code points). */
const cut = (text: string, n: number) => Array.from(text).slice(0, n).join("");

/** Python's `str()` of a value jobdata sent. */
function pyStr(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** jobdata's 422 body as the model reads it: its (German) detail, or pydantic's messages joined. */
function refusalDetail(body: string): string {
  let detail: unknown = "";
  try {
    const parsed: unknown = JSON.parse(body);
    detail =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? ((parsed as { detail?: unknown }).detail ?? "")
        : "";
  } catch {
    detail = "";
  }
  if (Array.isArray(detail))
    detail = detail
      .filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === "object" && !Array.isArray(e))
      .map((e) => pyStr(e.msg ?? ""))
      .join("; ");
  return cut(pyStr(detail), 300);
}

/** One jobdata search, sent as given (no AI, nothing stored): the calling model is the one choosing the filters. */
export async function findJobs(ctx: Ctx, args: Args) {
  if (await overLimit(`mcp-find:${ctx.user.id}`, FINDS_PER_MINUTE, 60))
    throw new ToolError(
      "Zu viele Suchen in kurzer Zeit. Warte eine Minute; mehrere Begriffe passen in eine Suche " +
        "(q: „Demenz oder Alzheimer“).",
    );
  const { q = "", location = "", radius_km = "", required_text = "", excluded_text = "", companies = "" } = args;
  const { offer_type = "", posted_days = "", include_remote = "" } = args;
  const offset = pageNumber(args.offset ?? "0", "offset", 0, 999);
  const limit = pageNumber(args.limit ?? "20", "limit", 1, 50);
  const all: FinderQuery = {
    q: cut(q.trim(), 300),
    location: location.trim(),
    radius_km: radius_km && location.trim() ? pageNumber(radius_km, "radius_km", 1, 500) : "",
    required_text: terms(required_text),
    excluded_text: terms(excluded_text),
    companies: terms(companies),
    offer_types: offer_type ? [offer_type] : [],
    posted_days: posted_days ? pageNumber(posted_days, "posted_days", 1, 365) : "",
    include_remote_anywhere: include_remote.toLowerCase() === "true" ? "true" : "",
  };
  const query = Object.fromEntries(Object.entries(all).filter(([, v]) => v !== "" && !(Array.isArray(v) && !v.length)));
  let answer;
  try {
    answer = await jobdataSearch({ ...query, page: Math.floor(offset / 100) + 1 });
  } catch (error) {
    if (error instanceof HttpError) {
      // Mostly a place jobdata can't pin down; its own (German) message says which.
      if (error.status === 422)
        throw new ToolError(`Die Jobsuche hat die Filter nicht angenommen: ${refusalDetail(error.body)}`);
      console.warn(`jobdata answered ${error.status} to find_jobs`);
      throw new ToolError(
        "Die Jobsuche ist gerade ausgelastet oder nicht erreichbar. Versuch es in einer Minute noch einmal.",
      );
    }
    // Timeout, DNS, no JOBDATA_API_KEY: nothing the model could act on.
    console.error("find_jobs failed", (error as Error)?.name);
    throw new ToolError("Die Jobsuche ist gerade nicht erreichbar.");
  }
  const owned = await ctx.db
    .select({ id: jobs.id, canonicalUrl: jobs.canonicalUrl })
    .from(jobs)
    .where(eq(jobs.ownerId, ctx.user.id))
    .orderBy(desc(jobs.createdAt), desc(jobs.id));
  const saved = new Map(owned.map((job) => [job.canonicalUrl, job.id]));
  const start = offset % 100;
  const page = answer.results.slice(start, start + limit);
  const more = start + page.length < answer.results.length || Boolean(answer.has_more);
  // One ad on two boards comes twice, with the same link.
  const links = answer.results.map((hit) => normalizeUrl(String(hit.canonical_url)));
  const hits = page.filter((_, i) => links.indexOf(links[start + i]!) === start + i);
  await rememberOffers(
    ctx,
    hits.map((hit) => (typeof hit.canonical_url === "string" ? normalizeUrl(hit.canonical_url) : "")),
  );
  return {
    results: hits.map((hit) => {
      const id = saved.get(normalizeUrl(String(hit.canonical_url)));
      return {
        title: hit.title,
        company: hit.company_name,
        location: hit.location_text,
        url: hit.canonical_url,
        posted: cut(String(hit.posted_at || ""), 10) || null,
        tags: jobTags({ ...hit, posted_at: null }),
        snippet: cut(String(hit.snippet || ""), 400),
        // Already among the user's applications: its ID for fetch.
        saved_id: id === undefined ? null : String(id),
      };
    }),
    total: answer.candidate_count,
    next_offset: more && page.length ? offset + page.length : null,
    hints: answer.hints ?? [],
    search_url: jobdataUrl(env.publicSiteUrl, query),
  };
}

/**
 * The text of an ad the user has not saved. Only links the app showed them (`offered`), fetched in their canonical
 * form: neither the model nor an ad it read can send the server elsewhere or append data to a link. Saves nothing.
 */
export async function readListing(ctx: Ctx, { url = "" }: Args) {
  const canonical = normalizeUrl(url);
  if (!(await offered(ctx, canonical)))
    throw new ToolError(
      "read_listing liest nur Anzeigen aus find_jobs oder get_suggestions. Gib deren url unverändert an.",
    );
  if (await overLimit(`mcp-read:${ctx.user.id}`, READS_PER_MINUTE, 60))
    throw new ToolError("Zu viele Anzeigen in kurzer Zeit. Warte eine Minute.");
  let page;
  try {
    page = await fetchPage(canonical, fetchSettings.options);
  } catch (error) {
    if (error instanceof ListingUnavailable)
      throw new ToolError("Die Anzeige ist nicht mehr online; die Stelle ist wohl vergeben.");
    if (error instanceof FetchError)
      throw new ToolError(
        `Die Anzeige ließ sich nicht laden: ${error.message} Nenne der Person den Link, statt Anforderungen zu raten.`,
      );
    throw error;
  }
  const ad = parse(page.pageTitle, page.text, page.structuredData);
  // Some pages show their text only with JavaScript but state it in their structured data.
  const described = plainText(ad.description);
  return {
    url,
    title: ad.title,
    company: ad.company,
    location: ad.location,
    valid_through: ad.validThrough,
    text: cut(described.length > page.text.length ? described : page.text, AD_TEXT),
  };
}

/** A search agent as the old finder_api.watches listed it (snake_case, timestamps as isoformat). */
function watchShape(w: Watch) {
  return {
    id: w.id,
    name: w.name,
    every: every(w.everyHours),
    every_hours: w.everyHours,
    brief: w.brief,
    since: pyIsoOrNull(w.since),
    last_run: pyIsoOrNull(w.lastRun),
    last_count: w.lastCount ?? null,
    failed: w.failed,
    paused: w.paused,
    ...(w.paused ? { paused_at: pyIsoOrNull(w.pausedAt) } : {}),
    filters: w.filters.map((f) => ({ key: f.key, label: f.label, value: f.value, hand: Boolean(f.hand) })),
    url: w.url,
    agent: w.agent,
    found: w.found,
    kept: w.kept,
    open: w.open,
    min_fit: w.minFit,
    notify: w.notify,
    hand: w.hand,
  };
}

/** The search agents, or null: not set up here, or unreachable right now. */
async function searchAgents(ctx: Ctx) {
  return (await listAgents(ctx))?.map(watchShape) ?? null;
}

/** What the search agents found and still waits in "Jobs auswählen", and the agents with their last run. */
export async function getSuggestions(ctx: Ctx, { since = "" }: Args) {
  const where = [eq(suggestions.ownerId, ctx.user.id), isNull(suggestions.dismissedAt)];
  if (since)
    where.push(
      gte(sql`(${suggestions.foundAt} at time zone 'Europe/Berlin')::date`, sql`${isoDate(since, "since")}::date`),
    );
  const [rows, [total]] = await Promise.all([
    ctx.db
      .select()
      .from(suggestions)
      .where(and(...where))
      .orderBy(desc(suggestions.foundAt), asc(suggestions.id))
      .limit(50),
    ctx.db
      .select({ n: count() })
      .from(suggestions)
      .where(and(...where)),
  ]);
  return {
    suggestions: rows.map((s) => ({
      title: s.title,
      company: s.company,
      location: s.location,
      url: s.url,
      snippet: cut(s.snippet, 400),
      tags: s.tags,
      found: utcDay(s.foundAt),
      fit: s.fitReason,
    })),
    total: total?.n ?? 0,
    search_agents: await searchAgents(ctx),
  };
}

/** Python's `urlsplit(url).query`. */
function queryPart(url: string): string {
  const head = url.split("#")[0]!;
  const at = head.indexOf("?");
  return at < 0 ? "" : head.slice(at + 1);
}

const EVERY_HOURS: Record<string, number> = { daily: 24, weekly: 168 };

/**
 * Saves a find_jobs search as a search agent. The agent adds the profile's exclusions on every run, in the search's
 * text_scope; they are title words, so like the app's own finder the search is saved title-only, unless it requires
 * words itself (find_jobs matched those in the whole ad): then that scope stays and the result says what it means.
 */
export async function saveSearchAgent(
  ctx: Ctx,
  { search_url = "", name = "", every: often = "daily", brief = "" }: Args,
) {
  let search = search_url;
  const query = fromJobdata(queryPart(search_url) || search_url);
  let note = "";
  if (Object.keys(query).length && !("text_scope" in query)) {
    if ((query.required_text as unknown[] | undefined)?.length)
      note =
        " Die Ausschlussbegriffe aus dem Profil gelten bei diesem Suchagenten für den ganzen Anzeigentext, " +
        "weil die Suche Pflichtbegriffe auch in der Beschreibung sucht.";
    else search = `?${pyUrlencode({ ...query, text_scope: "title" })}`;
  }
  let notice: string;
  try {
    ({ notice } = await watchCommand(ctx, "watch", {
      search,
      name,
      wish: brief,
      every_hours: EVERY_HOURS[often] ?? 0,
    }));
  } catch (error) {
    if (error instanceof ValidationError) {
      const messages = Object.values(error.fields).flat();
      // The agent or the job database is down: the old tool's own wording.
      if (messages.length === 1 && messages[0] === AGENT_DOWN)
        throw new ToolError("Der Suchagent ist gerade nicht erreichbar. Versuch es später noch einmal.");
      throw new ToolError(messages.join(" "));
    }
    throw error;
  }
  return { message: notice + note, search_agents: await searchAgents(ctx) };
}
