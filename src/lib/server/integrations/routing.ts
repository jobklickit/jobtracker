// Driving times from openrouteservice: `driving-car` directions,
// 10 s timeout, an answer of at most 64 KiB, a duration between 0 and 24 hours, minutes rounded up (at least 1).
// The key goes in the Authorization header, never in the URL. Paced like every rate-limited provider (pacing.ts).
import { paced } from "./pacing.ts";

export const ORS_URL = "https://api.openrouteservice.org/v2/directions/driving-car/json";
const MAX_BYTES = 64 * 1024;

export class RoutingError extends Error {
  constructor(cause?: unknown) {
    super("Die Fahrzeit konnte nicht berechnet werden.", { cause });
    this.name = "RoutingError";
  }
}

const network: typeof fetch = (input, init) =>
  process.env.VITEST ? Promise.reject(new Error("no network in tests")) : fetch(input, init);

/** Tests swap `fetch` for a fake. */
export const routingClient = { fetch: network, timeoutMs: 10_000 };

/** `(lat, lon)`, as the app stores positions. */
export type Point = readonly [number, number];

async function readBounded(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new Error("Response too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Python's float() of the duration: numbers and numeric strings. */
function seconds(value: unknown): number {
  if (typeof value === "number") return value;
  return typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
}

/** Driving minutes from `origin` to `destination`. Throws RoutingError for every failure. */
export function drivingMinutes(origin: Point, destination: Point, apiKey: string): Promise<number> {
  return paced("ors", async () => {
    try {
      const response = await routingClient.fetch(ORS_URL, {
        method: "POST",
        headers: { Authorization: apiKey, "Content-Type": "application/json" },
        // ORS takes longitude, latitude.
        body: JSON.stringify({
          coordinates: [
            [origin[1], origin[0]],
            [destination[1], destination[0]],
          ],
          instructions: false,
          geometry: false,
        }),
        signal: AbortSignal.timeout(routingClient.timeoutMs),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const answer = JSON.parse(await readBounded(response)) as { routes: { summary: { duration: unknown } }[] };
      const duration = seconds(answer.routes[0]!.summary.duration);
      if (!Number.isFinite(duration) || duration < 0 || duration > 24 * 60 * 60) throw new Error("Invalid duration");
      return Math.max(1, Math.ceil(duration / 60));
    } catch (error) {
      throw new RoutingError(error);
    }
  });
}
