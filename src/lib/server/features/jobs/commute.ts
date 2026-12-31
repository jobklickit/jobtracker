// Whether a job's stored travel time still answers today's question.
// Pure functions: the job page shows the minutes only while
// they are current. The estimate itself (openrouteservice) is the worker's: geo.ts.

/** Stored estimates are reused for 30 days. */
export const COMMUTE_CACHE_DAYS = 30;
/** A failed estimate is tried again after one day. */
export const COMMUTE_RETRY_DAYS = 1;
/** Stored on the job when openrouteservice gave no time. */
export const COMMUTE_ERROR = "Fahrzeit aktuell nicht verfügbar";

/** The profile's address as one line: street, "postal code city", country. */
export function homeAddress(profile: { street: string; postalCode: string; city: string; country: string }): string {
  return [profile.street, `${profile.postalCode} ${profile.city}`.trim(), profile.country].filter(Boolean).join(", ");
}

/** "company, location" of the non-empty ones: what the job was geocoded for. */
export function jobPlace(job: { company: string; location: string }): string {
  return [job.company, job.location].filter(Boolean).join(", ");
}

/** Python's repr of a float, so the cache key matches what the old worker stored (`9.0`, `48.52`, `5e-05`). */
function pyFloat(value: number): string {
  if (Number.isInteger(value) && Math.abs(value) < 1e16) return value.toFixed(1);
  if (value !== 0 && Math.abs(value) < 1e-4) return value.toExponential().replace(/e([+-])(\d)$/, "e$10$2");
  return String(value);
}

/** Python's json.dumps(ensure_ascii=False) of `[text, lat, lon]`. */
function key(text: string, lat: number, lon: number): string {
  return `[${JSON.stringify(text)}, ${pyFloat(lat)}, ${pyFloat(lon)}]`;
}

const valid = (lat: number | null, lon: number | null): boolean =>
  lat !== null &&
  lon !== null &&
  Number.isFinite(lat) &&
  Number.isFinite(lon) &&
  lat >= -90 &&
  lat <= 90 &&
  lon >= -180 &&
  lon <= 180;

export interface CommuteJob {
  company: string;
  location: string;
  lat: number | null;
  lon: number | null;
  geocodedFor: string;
  commuteOrigin: string;
  commuteDestination: string;
  commuteMinutes: number | null;
  commuteCheckedAt: Date | null;
  commuteError?: string;
}

export interface CommuteHome {
  address: string;
  lat: number | null;
  lon: number | null;
  geocodedFor: string;
}

/** The (origin, destination) cache key an estimate is made for; null while either end is unknown or stale. */
export function routeInputs(job: CommuteJob, home: CommuteHome): [string, string] | null {
  if (!home.address || !job.location) return null;
  if (home.geocodedFor !== home.address || job.geocodedFor !== jobPlace(job)) return null;
  if (!valid(home.lat, home.lon) || !valid(job.lat, job.lon)) return null;
  return [key(home.address, home.lat!, home.lon!), key(jobPlace(job), job.lat!, job.lon!)];
}

/** The stored minutes were computed for today's home and job position, less than 30 days ago. */
export function commuteCurrent(job: CommuteJob, home: CommuteHome, now = new Date()): boolean {
  const inputs = routeInputs(job, home);
  return Boolean(
    inputs &&
    inputs[0] === job.commuteOrigin &&
    inputs[1] === job.commuteDestination &&
    job.commuteMinutes !== null &&
    job.commuteCheckedAt &&
    job.commuteCheckedAt.getTime() > now.getTime() - COMMUTE_CACHE_DAYS * 86_400_000,
  );
}

/** Whether the worker should ask openrouteservice again for `inputs`. */
export function commuteDue(job: CommuteJob, inputs: [string, string], now = new Date()): boolean {
  const sameRoute = inputs[0] === job.commuteOrigin && inputs[1] === job.commuteDestination;
  const days = job.commuteMinutes !== null ? COMMUTE_CACHE_DAYS : COMMUTE_RETRY_DAYS;
  return !(sameRoute && job.commuteCheckedAt && job.commuteCheckedAt.getTime() > now.getTime() - days * 86_400_000);
}

/**
 * What the page says about the estimate: `current`, `off` (no
 * openrouteservice key), or why there is none yet: the home address or the job's location is missing, the last
 * attempt failed for today's route, or the worker is still on it.
 */
export type EstimateState = "current" | "off" | "needs_address" | "needs_location" | "failed" | "pending";

export function estimateState(job: CommuteJob, home: CommuteHome, enabled: boolean, now = new Date()): EstimateState {
  if (commuteCurrent(job, home, now)) return "current";
  if (!enabled) return "off";
  if (!home.address) return "needs_address";
  if (!job.location) return "needs_location";
  const inputs = routeInputs(job, home);
  if (job.commuteError && inputs && inputs[0] === job.commuteOrigin && inputs[1] === job.commuteDestination)
    return "failed";
  return "pending";
}

/** The home's `(lat, lon)` when its address is on the map and current, else null. */
export function homePosition(home: CommuteHome): [number, number] | null {
  if (!home.address || home.geocodedFor !== home.address || home.lat === null || home.lon === null) return null;
  return [home.lat, home.lon];
}

/** What a suggestion's estimate was made from; null without a current home. */
export function originKey(home: CommuteHome): string | null {
  const position = homePosition(home);
  return position ? key(home.address, ...position).slice(0, 500) : null;
}
