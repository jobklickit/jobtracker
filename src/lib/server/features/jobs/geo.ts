// Map positions and travel times in the background.
// Instead of the
// worker's sweep every pass, a change enqueues the work: a job's company or location changed → geocode it; a job or
// the home was found on the map → estimate the travel time. Nominatim and openrouteservice each have their own queue,
// worked one job at a time and paced 1.1 s apart (integrations/pacing.ts), so AI tasks never wait behind them. Two
// schedules catch what an event missed: lookups that failed on the network, and estimates that expired (30 days) or
// failed (retried after a day).
import { and, asc, eq, isNotNull, lt, ne, or, sql } from "drizzle-orm";
import { getDb, type Db } from "../../db/client.ts";
import { jobs, profiles } from "../../db/schema/index.ts";
import { env } from "../../env.ts";
import { geocode, type Position } from "../../integrations/geocoding.ts";
import { drivingMinutes, RoutingError } from "../../integrations/routing.ts";
import { notify } from "../../live/notify.ts";
import { defineTask, enqueue } from "../../queue/boss.ts";
import { COMMUTE_ERROR, commuteDue, homeAddress, jobPlace, routeInputs } from "./commute.ts";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Estimates a recheck enqueues per run. */
const COMMUTE_BATCH = 10;
/** Home lookups the sweep retries per run. */
const HOME_BATCH = 10;

// --- Job positions ---------------------------------------------------------------------------------------------

export type GeocodeOutcome = "found" | "not_found" | "cleared" | "skipped";

/**
 * Looks a job up on the map: "company, location" first (finds the actual site), then the location alone. The
 * looked-up string is remembered, also when nothing was found, so the job is looked up again only after its company or
 * location changed. A job without both has no position. Network trouble throws and leaves the job pending; the task
 * is retried. A result for a place the user changed meanwhile is dropped (the change enqueued its own lookup).
 */
export async function geocodeJob(jobId: number): Promise<GeocodeOutcome> {
  const db = getDb();
  const [job] = await db
    .select({ company: jobs.company, location: jobs.location, geocodedFor: jobs.geocodedFor })
    .from(jobs)
    .where(eq(jobs.id, jobId));
  if (!job) return "skipped";
  const place = jobPlace(job);
  if (place === job.geocodedFor) return "skipped";

  let position: Position | null = null;
  for (const query of new Set([place, job.location].filter(Boolean))) {
    position = await geocode(query);
    if (position) break;
  }

  const stored = await db.transaction(async (tx) => {
    const [current] = await tx
      .select({ ownerId: jobs.ownerId, company: jobs.company, location: jobs.location })
      .from(jobs)
      .where(eq(jobs.id, jobId))
      .for("update");
    if (!current || jobPlace(current) !== place) return false;
    await tx
      .update(jobs)
      // A background result: updated_at ("the user changed the job") stays.
      .set({
        lat: position?.lat ?? null,
        lon: position?.lon ?? null,
        geocodedFor: place,
        updatedAt: sql`${jobs.updatedAt}`,
      })
      .where(eq(jobs.id, jobId));
    await notify(tx, { userId: current.ownerId, topic: "job", id: jobId });
    return true;
  });
  if (!stored) return "skipped";
  if (position) await enqueueCommute(jobId);
  return position ? "found" : place ? "not_found" : "cleared";
}

// --- The home address ------------------------------------------------------------------------------------------

/**
 * Looks the profile's home address up once per address. A country alone is no home (it would pin the middle of the
 * country): without a postal code or city the address gets no position and no request. Once found, every job with a
 * location gets a travel-time estimate.
 */
export async function geocodeHome(userId: number): Promise<GeocodeOutcome> {
  const db = getDb();
  const [profile] = await db
    .select({
      street: profiles.street,
      postalCode: profiles.postalCode,
      city: profiles.city,
      country: profiles.country,
      geocodedFor: profiles.geocodedFor,
    })
    .from(profiles)
    .where(eq(profiles.userId, userId));
  if (!profile) return "skipped";
  const address = homeAddress(profile);
  if (address === profile.geocodedFor) return "skipped";
  const position = profile.postalCode || profile.city ? await geocode(address) : null;

  const stored = await db.transaction(async (tx) => {
    const [current] = await tx
      .select({
        street: profiles.street,
        postalCode: profiles.postalCode,
        city: profiles.city,
        country: profiles.country,
      })
      .from(profiles)
      .where(eq(profiles.userId, userId))
      .for("update");
    if (!current || homeAddress(current) !== address) return false;
    await tx
      .update(profiles)
      .set({ lat: position?.lat ?? null, lon: position?.lon ?? null, geocodedFor: address })
      .where(eq(profiles.userId, userId));
    return true;
  });
  if (!stored) return "skipped";
  if (position && env.orsApiKey) {
    const located = await db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.ownerId, userId), ne(jobs.location, "")))
      .orderBy(asc(jobs.id));
    for (const { id } of located) await enqueueCommute(id);
  }
  return position ? "found" : address ? "not_found" : "cleared";
}

// --- Travel times ----------------------------------------------------------------------------------------------

async function route(db: Db | Tx, jobId: number, lock = false) {
  const query = db
    .select({
      ownerId: jobs.ownerId,
      company: jobs.company,
      location: jobs.location,
      lat: jobs.lat,
      lon: jobs.lon,
      geocodedFor: jobs.geocodedFor,
      commuteOrigin: jobs.commuteOrigin,
      commuteDestination: jobs.commuteDestination,
      commuteMinutes: jobs.commuteMinutes,
      commuteCheckedAt: jobs.commuteCheckedAt,
      street: profiles.street,
      postalCode: profiles.postalCode,
      city: profiles.city,
      country: profiles.country,
      homeLat: profiles.lat,
      homeLon: profiles.lon,
      homeGeocodedFor: profiles.geocodedFor,
    })
    .from(jobs)
    .innerJoin(profiles, eq(profiles.userId, jobs.ownerId))
    .where(eq(jobs.id, jobId));
  const [row] = lock ? await query.for("update", { of: jobs }) : await query;
  if (!row) return null;
  const home = { address: homeAddress(row), lat: row.homeLat, lon: row.homeLon, geocodedFor: row.homeGeocodedFor };
  return { row, home, inputs: routeInputs(row, home) };
}

export type CommuteOutcome = "estimated" | "failed" | "skipped";

/**
 * Asks openrouteservice for the driving time from home to the job, when both are on the map and the stored estimate
 * is not for today's route or is older than 30 days (a failed one: one day). A failure is stored as "Fahrzeit aktuell
 * nicht verfügbar" and tried again after a day. Without ORS_API_KEY nothing happens. The mode is always "car".
 */
export async function estimateCommute(jobId: number): Promise<CommuteOutcome> {
  const apiKey = env.orsApiKey;
  if (!apiKey) return "skipped";
  const db = getDb();
  const before = await route(db, jobId);
  if (!before?.inputs || !commuteDue(before.row, before.inputs)) return "skipped";
  const { row, home, inputs } = before;

  let minutes: number | null = null;
  let error = "";
  try {
    minutes = await drivingMinutes([home.lat!, home.lon!], [row.lat!, row.lon!], apiKey);
  } catch (caught) {
    if (!(caught instanceof RoutingError)) throw caught;
    error = COMMUTE_ERROR;
    console.warn(`ORS driving estimate failed for job ${jobId}; retry after one day`);
  }

  return db.transaction(async (tx) => {
    const now = await route(tx, jobId, true);
    // Home or job moved while ORS answered: that change enqueued its own estimate.
    if (!now?.inputs || now.inputs[0] !== inputs[0] || now.inputs[1] !== inputs[1]) return "skipped" as const;
    await tx
      .update(jobs)
      .set({
        commuteMinutes: minutes,
        commuteMode: "car",
        commuteOrigin: inputs[0],
        commuteDestination: inputs[1],
        commuteCheckedAt: new Date(),
        commuteError: error,
        updatedAt: sql`${jobs.updatedAt}`,
      })
      .where(eq(jobs.id, jobId));
    await notify(tx, { userId: now.row.ownerId, topic: "job", id: jobId });
    return error ? ("failed" as const) : ("estimated" as const);
  });
}

// --- Tasks -----------------------------------------------------------------------------------------------------

/** One Nominatim queue for jobs and homes: one request at a time, 1.1 s apart. */
export const geocodeTask = defineTask<{ jobId: number } | { userId: number }>({
  name: "geo-geocode",
  retryLimit: 3,
  retryDelay: 60,
  async handler(data) {
    if ("jobId" in data) await geocodeJob(data.jobId);
    else await geocodeHome(data.userId);
  },
});

/** The openrouteservice queue. */
export const commuteTask = defineTask<{ jobId: number }>({
  name: "geo-commute",
  retryLimit: 2,
  retryDelay: 60,
  async handler({ jobId }) {
    await estimateCommute(jobId);
  },
});

/** After a job's company or location changed (or a new job has one). */
export function enqueueJobGeocode(jobId: number) {
  return enqueue(geocodeTask, { jobId }, { key: `geocode:job:${jobId}` });
}

/** After the profile's address changed (profile page, onboarding). */
export function enqueueHomeGeocode(userId: number) {
  return enqueue(geocodeTask, { userId }, { key: `geocode:home:${userId}` });
}

/** Only with an openrouteservice key; the task itself decides whether an estimate is due. */
export async function enqueueCommute(jobId: number): Promise<string | null> {
  if (!env.orsApiKey) return null;
  return enqueue(commuteTask, { jobId }, { key: `commute:${jobId}` });
}

/** "company, location" in SQL (jobPlace). */
const placeSql = sql`concat_ws(', ', nullif(${jobs.company}, ''), nullif(${jobs.location}, ''))`;
/** The home address in SQL (homeAddress). */
const addressSql = sql`concat_ws(', ', nullif(${profiles.street}, ''),
  nullif(btrim(${profiles.postalCode} || ' ' || ${profiles.city}), ''), nullif(${profiles.country}, ''))`;

/**
 * Lookups an event did not finish: the enqueue was lost or the provider stayed unreachable through the retries. Jobs
 * whose company or location changed since their last lookup, and up to 10 homes. Returns how many were enqueued.
 */
export async function geocodePending(): Promise<{ jobs: number; homes: number }> {
  const db = getDb();
  const pendingJobs = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(sql`${jobs.geocodedFor} <> ${placeSql}`)
    .orderBy(asc(jobs.id));
  for (const { id } of pendingJobs) await enqueueJobGeocode(id);
  const homes = await db
    .select({ userId: profiles.userId })
    .from(profiles)
    .where(sql`${profiles.geocodedFor} <> ${addressSql}`)
    .orderBy(asc(profiles.id))
    .limit(HOME_BATCH);
  for (const { userId } of homes) await enqueueHomeGeocode(userId);
  return { jobs: pendingJobs.length, homes: homes.length };
}

/**
 * Estimates that are due by age: never made, older than 30 days, or failed more than a day ago, for jobs and homes
 * that are on the map. Least recently checked first, at most 10 per run. (A moved home or job enqueues its own.)
 */
export async function commutesDue(now = new Date()): Promise<number> {
  if (!env.orsApiKey) return 0;
  const day = 86_400_000;
  const due = await getDb()
    .select({ id: jobs.id })
    .from(jobs)
    .innerJoin(profiles, eq(profiles.userId, jobs.ownerId))
    .where(
      and(
        ne(jobs.location, ""),
        isNotNull(jobs.lat),
        isNotNull(jobs.lon),
        isNotNull(profiles.lat),
        isNotNull(profiles.lon),
        sql`${jobs.geocodedFor} = ${placeSql}`,
        ne(profiles.geocodedFor, ""),
        sql`${profiles.geocodedFor} = ${addressSql}`,
        or(
          sql`${jobs.commuteCheckedAt} is null`,
          and(isNotNull(jobs.commuteMinutes), lt(jobs.commuteCheckedAt, new Date(now.getTime() - 30 * day))),
          and(sql`${jobs.commuteMinutes} is null`, lt(jobs.commuteCheckedAt, new Date(now.getTime() - day))),
        ),
      ),
    )
    .orderBy(sql`${jobs.commuteCheckedAt} asc nulls first`, asc(jobs.id))
    .limit(COMMUTE_BATCH);
  for (const { id } of due) await enqueueCommute(id);
  return due.length;
}

export const geocodeSweepTask = defineTask<object>({
  name: "geo-geocode-sweep",
  cron: "17 * * * *",
  retryLimit: 0,
  async handler() {
    await geocodePending();
  },
});

export const commuteRecheckTask = defineTask<object>({
  name: "geo-commute-recheck",
  cron: "*/5 * * * *",
  retryLimit: 0,
  async handler() {
    await commutesDue();
  },
});
