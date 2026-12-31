// Driving time to a finder suggestion: the job page's estimate
// (openrouteservice driving-car, integrations/routing.ts) from the profile's geocoded home. Made only when the user
// opens the suggestion, one at a time: the page asks (`requestCommute`), the worker estimates (`estimateCommute`, task
// `finder-commute`, one at a time and paced 1.1 s with every other openrouteservice call) and the live update shows
// it. Cached on the row for 30 days, a failed route or a missing workplace for one day. The workplace comes from the
// job database's job details (its geocoded locations, the one nearest home), so there is no Nominatim lookup.
// Over a limit or with the job database unreachable nothing is stored; the next open tries again.
import { and, eq } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { getDb, type Db } from "../../db/client.ts";
import { profiles, suggestions } from "../../db/schema/index.ts";
import { env } from "../../env.ts";
import { overLimit } from "../../http/rate-limit.ts";
import { HttpError } from "../../integrations/http.ts";
import * as jobdata from "../../integrations/jobdata.ts";
import { drivingMinutes, RoutingError, type Point } from "../../integrations/routing.ts";
import { notify } from "../../live/notify.ts";
import {
  COMMUTE_CACHE_DAYS,
  COMMUTE_RETRY_DAYS,
  homeAddress,
  homePosition,
  originKey,
  type CommuteHome,
} from "../jobs/commute.ts";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
const DAY = 86_400_000;

// openrouteservice's free plan allows 40 routes a minute and 2,000 a day, shared with the job estimates: these
// counters keep well below.
export const COMMUTE_PER_USER = { limit: 40, seconds: 3600 } as const;
export const COMMUTE_SHARED = [
  ["ors:minute", 25, 60],
  ["ors:day", 1200, 86_400],
] as const;

/** Counts one estimate; true when over a limit: the user's first, then the shared ones in order. */
async function commuteBusy(userId: number): Promise<boolean> {
  if (await overLimit(`commute:${userId}`, COMMUTE_PER_USER.limit, COMMUTE_PER_USER.seconds)) return true;
  for (const [key, limit, seconds] of COMMUTE_SHARED) if (await overLimit(key, limit, seconds)) return true;
  return false;
}

export interface SuggestionHome extends CommuteHome {
  city: string;
}

/** The profile's home as the estimate needs it (no profile: no home). */
export async function suggestionHome(db: Db | Tx, userId: number): Promise<SuggestionHome> {
  const [row] = await db
    .select({
      street: profiles.street,
      postalCode: profiles.postalCode,
      city: profiles.city,
      country: profiles.country,
      lat: profiles.lat,
      lon: profiles.lon,
      geocodedFor: profiles.geocodedFor,
    })
    .from(profiles)
    .where(eq(profiles.userId, userId));
  if (!row) return { address: "", lat: null, lon: null, geocodedFor: "", city: "" };
  return { address: homeAddress(row), lat: row.lat, lon: row.lon, geocodedFor: row.geocodedFor, city: row.city };
}

/** An estimate is possible at all: openrouteservice is set up and the home is on the map. */
export function commuteAvailable(home: CommuteHome): boolean {
  return Boolean(env.orsApiKey) && homePosition(home) !== null;
}

/** "Ab <Ort>" on the card: the home's city (or "zu Hause"), null when no estimate is possible. */
export function commuteHome(home: SuggestionHome): string | null {
  return commuteAvailable(home) ? home.city || "zu Hause" : null;
}

type Stored = Pick<typeof suggestions.$inferSelect, "commuteMinutes" | "commuteFrom" | "commuteCheckedAt">;

/**
 * The stored estimate if it was made from today's home and is fresh: `checked` with the minutes (null
 * = no route or no workplace), else not checked.
 */
export function currentCommute(
  suggestion: Stored,
  home: CommuteHome,
  now = new Date(),
): { checked: boolean; minutes: number | null } {
  const none = { checked: false, minutes: null };
  if (!commuteAvailable(home) || suggestion.commuteFrom !== originKey(home) || !suggestion.commuteCheckedAt)
    return none;
  const days = suggestion.commuteMinutes !== null ? COMMUTE_CACHE_DAYS : COMMUTE_RETRY_DAYS;
  if (suggestion.commuteCheckedAt.getTime() <= now.getTime() - days * DAY) return none;
  return { checked: true, minutes: suggestion.commuteMinutes };
}

export interface CommuteAnswer {
  id: number;
  minutes: number | null;
  checked: boolean;
}

/**
 * The user opened suggestion `id` (any of theirs): a current estimate answers at once; otherwise the worker makes
 * one and the live update brings it, and the answer is "not checked". Null for a suggestion that is not theirs.
 */
export async function requestCommute(
  ctx: Ctx,
  id: number,
  enqueue: (id: number) => Promise<unknown>,
): Promise<CommuteAnswer | null> {
  const [row] = await ctx.db
    .select({
      id: suggestions.id,
      commuteMinutes: suggestions.commuteMinutes,
      commuteFrom: suggestions.commuteFrom,
      commuteCheckedAt: suggestions.commuteCheckedAt,
    })
    .from(suggestions)
    .where(and(eq(suggestions.id, id), eq(suggestions.ownerId, ctx.user.id)));
  if (!row) return null;
  const home = await suggestionHome(ctx.db, ctx.user.id);
  const current = currentCommute(row, home);
  if (!current.checked && commuteAvailable(home)) await enqueue(row.id);
  return { id: row.id, ...current };
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/**
 * The job database's geocoded workplace nearest to `start` (a job may list several), or null: none listed, or the ad
 * closed (404). Other failures (unreachable, not configured) throw.
 */
export async function workplace(jobdataId: string, start: Point): Promise<Point | null> {
  let detail: Record<string, unknown>;
  try {
    detail = await jobdata.job(jobdataId);
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 404) throw error;
    detail = {}; // the ad closed: no workplace, stored as "no estimate"
  }
  const places: Point[] = [];
  for (const place of Array.isArray(detail.locations) ? detail.locations : []) {
    const { lat, lon } = (place ?? {}) as { lat?: unknown; lon?: unknown };
    if (finite(lat) && finite(lon)) places.push([lat, lon]);
  }
  const distance = (p: Point) => (p[0] - start[0]) ** 2 + (p[1] - start[1]) ** 2;
  return places.reduce<Point | null>((best, p) => (best === null || distance(p) < distance(best) ? p : best), null);
}

export type SuggestionCommuteOutcome = "estimated" | "none" | "busy" | "skipped";

/**
 * The task's run: skipped when a current estimate exists or none is possible; "busy" (nothing stored)
 * over a rate limit or when the job database cannot be reached; else the minutes, or null for no workplace or no route, are stored for
 * today's home. The workplace found is remembered on the row. A result for a home that moved meanwhile is dropped.
 */
export async function estimateCommute(suggestionId: number, now = () => new Date()): Promise<SuggestionCommuteOutcome> {
  const db = getDb();
  const [suggestion] = await db.select().from(suggestions).where(eq(suggestions.id, suggestionId));
  if (!suggestion) return "skipped";
  const home = await suggestionHome(db, suggestion.ownerId);
  if (currentCommute(suggestion, home, now()).checked || !commuteAvailable(home)) return "skipped";
  // Over a limit: nothing stored, the next open tries again.
  if (await commuteBusy(suggestion.ownerId)) return "busy";
  const start = homePosition(home)!;
  const origin = originKey(home)!;

  let minutes: number | null = null;
  try {
    let place: Point | null =
      suggestion.lat !== null && suggestion.lon !== null ? [suggestion.lat, suggestion.lon] : null;
    if (!place) {
      place = await workplace(suggestion.jobdataId, start);
      if (place)
        await db.update(suggestions).set({ lat: place[0], lon: place[1] }).where(eq(suggestions.id, suggestionId));
    }
    minutes = place ? await drivingMinutes(start, place, env.orsApiKey) : null;
  } catch (error) {
    if (!(error instanceof RoutingError)) {
      // The job database unreachable or not configured: nothing stored, the next open tries again.
      console.warn(`Commute for suggestion ${suggestionId}: job database unavailable (${(error as Error)?.name})`);
      return "busy";
    }
    console.warn(`ORS estimate for suggestion ${suggestionId} failed; retry after one day`);
  }

  return db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ id: suggestions.id })
      .from(suggestions)
      .where(eq(suggestions.id, suggestionId))
      .for("update");
    if (!locked || originKey(await suggestionHome(tx, suggestion.ownerId)) !== origin) return "skipped" as const;
    await tx
      .update(suggestions)
      .set({ commuteMinutes: minutes, commuteFrom: origin, commuteCheckedAt: now() })
      .where(eq(suggestions.id, suggestionId));
    await notify(tx, { userId: suggestion.ownerId, topic: "suggestions" });
    return minutes === null ? ("none" as const) : ("estimated" as const);
  });
}
