// Addresses to coordinates with OpenStreetMap Nominatim. Its usage policy: identify the
// app, at most one request per second (pacing.ts), cache the results (the callers store them with the looked-up
// string). Only the worker calls it, never a page request.
import { pyUrlencode } from "./http.ts";
import { paced } from "./pacing.ts";

export const NOMINATIM = "https://nominatim.openstreetmap.org/search";
export const USER_AGENT = "jobklick.it/0.1 (job application tracker; https://jobklick.it)";

/** The provider could not answer (network, timeout, an HTTP error, an unreadable body): try again later. */
export class GeocodingUnavailable extends Error {
  constructor(cause: unknown) {
    super(`geocoding failed: ${String(cause)}`, { cause });
    this.name = "GeocodingUnavailable";
  }
}

/** The default client refuses inside the test runner, so no test reaches the real service by accident. */
const network: typeof fetch = (input, init) =>
  process.env.VITEST ? Promise.reject(new Error("no network in tests")) : fetch(input, init);

/** Tests swap `fetch` for a fake. */
export const nominatimClient = { fetch: network, timeoutMs: 10_000 };

export interface Position {
  lat: number;
  lon: number;
}

/** Python's float() of a number or numeric string; NaN for anything else. */
function coordinate(value: unknown): number {
  if (typeof value === "number") return value;
  return typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
}

/** The best match's position, or null when nothing was found. Throws GeocodingUnavailable. */
export function geocode(query: string): Promise<Position | null> {
  return paced("nominatim", async () => {
    let hits: unknown;
    try {
      const response = await nominatimClient.fetch(
        `${NOMINATIM}?${pyUrlencode({ q: query, format: "jsonv2", limit: 1 })}`,
        {
          headers: { "User-Agent": USER_AGENT, "Accept-Language": "de" },
          signal: AbortSignal.timeout(nominatimClient.timeoutMs),
        },
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      hits = await response.json();
    } catch (error) {
      throw new GeocodingUnavailable(error);
    }
    if (!Array.isArray(hits)) throw new GeocodingUnavailable("malformed answer");
    if (hits.length === 0) return null;
    const best = hits[0] as { lat?: unknown; lon?: unknown };
    // Nominatim sends the coordinates as strings.
    const lat = coordinate(best.lat);
    const lon = coordinate(best.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new GeocodingUnavailable("malformed answer");
    return { lat, lon };
  });
}
