// Fixed-window rate limits: one counter row per key and window in
// `rate_limit_counters`, shared by every process (web and worker), counted with one atomic upsert per hit and
// saturating at limit + 1. Over a limit the answer is the old plain-text 429 with `Retry-After`. RATELIMIT_ENABLED=0
// turns every limit off. Expired rows are deleted on a schedule (features/housekeeping/tasks.ts).
//
// Who uses it: `limitRequest` below (hooks.server.ts: sign-in, sign-up, password reset, address confirmation,
// feedback and every write), MCP (per user and per find_jobs call), the finder's commute estimates (per user, and
// openrouteservice's shared minute and day).
// The AI hourly limit counts usage rows instead (ai/budget.ts).
import { createHash } from "node:crypto";
import type { RequestEvent } from "@sveltejs/kit";
import { lt, sql } from "drizzle-orm";
import { getDb, type Db } from "../db/client.ts";
import { rateLimitCounters } from "../db/schema/index.ts";
import { env } from "../env.ts";

/** The clock the windows are cut from (tests move it). */
export const rateLimitClock = { now: () => Date.now() };

/** The counter row of `key` in the window around `nowMs`: SHA-256 of "<key>:<period>:<window>", and its expiry. */
export function rateLimitSlot(
  key: string,
  periodSeconds: number,
  nowMs = rateLimitClock.now(),
): { slot: string; expiresAt: Date } {
  const window = Math.floor(nowMs / (periodSeconds * 1000));
  return {
    slot: createHash("sha256").update(`${key}:${periodSeconds}:${window}`).digest("hex"),
    expiresAt: new Date(((window + 1) * periodSeconds + 5) * 1000),
  };
}

/** Counts `amount` hits for `key`; true once there were more than `limit` in the current `periodSeconds` window. */
export async function overLimit(
  key: string,
  limit: number,
  periodSeconds: number,
  { amount = 1, db = getDb() }: { amount?: number; db?: Db } = {},
): Promise<boolean> {
  if (!env.rateLimitEnabled) return false;
  const { slot, expiresAt } = rateLimitSlot(key, periodSeconds);
  const cap = limit + 1;
  // Postgres serialises conflicting upserts; saturation bounds the counter even under a flood.
  const [row] = await db
    .insert(rateLimitCounters)
    .values({ key: slot, hits: Math.min(amount, cap), expiresAt })
    .onConflictDoUpdate({
      target: rateLimitCounters.key,
      set: { hits: sql`least(${rateLimitCounters.hits} + excluded.hits, ${cap})` },
    })
    .returning({ hits: rateLimitCounters.hits });
  return row!.hits > limit;
}

/** Deletes the counters whose window ended (plus 5 seconds) before `now`; returns how many. */
export async function deleteExpiredRateLimits(db: Db, now = new Date()): Promise<number> {
  const gone = await db
    .delete(rateLimitCounters)
    .where(lt(rateLimitCounters.expiresAt, now))
    .returning({ key: rateLimitCounters.key });
  return gone.length;
}

/** Forgets every counter (tests). */
export async function resetRateLimits(db: Db = getDb()): Promise<void> {
  await db.delete(rateLimitCounters);
}

export const TOO_MANY_REQUESTS = "Zu viele Anfragen. Warte kurz und versuch es dann noch einmal.";

/** The 429 answer: plain German text and `Retry-After` in seconds. */
export function tooManyRequests(retryAfter: number): Response {
  return new Response(TOO_MANY_REQUESTS, {
    status: 429,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Retry-After": String(retryAfter) },
  });
}

// Per client IP, before the write limit and in addition to it: every attempt runs the deliberately slow
// password hash or sends mail. The key keeps the old app's path. A path matches itself and anything below it.
const STRICT: readonly (readonly [path: string, key: string, limit: number, seconds: number])[] = [
  ["/login", "/internal/auth/login", 10, 60],
  ["/register", "/internal/auth/register", 5, 3600],
  ["/feedback", "/internal/feedback", 10, 3600],
  // New (no old path): asking for a reset link and confirming the address send mail, setting a new password hashes.
  ["/forgot-password", "/auth/forgot-password", 5, 3600],
  ["/reset-password", "/auth/reset-password", 10, 3600],
  ["/verify-email", "/auth/verify-email", 5, 3600],
];

/** Any other write: 60 a minute per signed-in user (session), else per IP. */
export const WRITES = { limit: 60, seconds: 60 } as const;

// MCP (/mcp and /mcp/<token>, nothing else starting with those letters) limits per user itself, and failed sign-ins
// per IP (the providers call from shared IPs); the job agent posts every user's run from one IP,
// authenticated by AGENT_SECRET.
const UNLIMITED = ["/api/agent/", "/api/v1/agent/"];
const unlimited = (path: string) =>
  path === "/mcp" || path.startsWith("/mcp/") || UNLIMITED.some((prefix) => path.startsWith(prefix));
const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

type LimitedEvent = Pick<RequestEvent, "request" | "url" | "locals" | "getClientAddress">;

/**
 * The visitor's address: behind the TLS proxy (APP_HTTPS) the X-Real-IP header the proxy always overwrites,
 * otherwise the socket's address, so a client cannot dodge a limit with its own header.
 */
export function clientIp(event: Pick<RequestEvent, "request" | "getClientAddress">): string {
  const real = event.request.headers.get("x-real-ip")?.trim();
  if (env.https && real) return real;
  try {
    return event.getClientAddress();
  } catch {
    return "";
  }
}

/**
 * The 429 for a request. A page's form action sent in the background (`use:enhance`, `x-sveltekit-action`) gets it
 * as an action result, so the form can show the message; everything else gets the old plain text.
 */
function refuse(request: Request, retryAfter: number, vary: boolean): Response {
  const response =
    request.headers.get("x-sveltekit-action") === "true"
      ? Response.json(
          { type: "error", error: { message: TOO_MANY_REQUESTS } },
          { status: 429, headers: { "Retry-After": String(retryAfter) } },
        )
      : tooManyRequests(retryAfter);
  // The write limit reads the session.
  if (vary) response.headers.set("Vary", "Cookie");
  return response;
}

/** The old rate limit middleware: a 429 answer for a write over a limit, else null. Runs after the session lookup. */
export async function limitRequest(event: LimitedEvent): Promise<Response | null> {
  const path = event.url.pathname;
  if (!UNSAFE.has(event.request.method) || unlimited(path)) return null;
  const ip = clientIp(event);
  for (const [page, key, limit, seconds] of STRICT)
    if ((path === page || path.startsWith(`${page}/`)) && (await overLimit(`${key}:${ip}`, limit, seconds)))
      return refuse(event.request, seconds, false);
  const who = event.locals.user ? `u${event.locals.user.id}` : `ip${ip}`;
  if (await overLimit(`w:${who}`, WRITES.limit, WRITES.seconds)) return refuse(event.request, WRITES.seconds, true);
  return null;
}
