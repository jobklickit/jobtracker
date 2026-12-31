// The job agent's callbacks: an external
// contract, down to the bytes of an answer. Only the
// agent knows AGENT_SECRET (`Authorization: Bearer <secret>`, compared in constant time); `owner` names an active
// user. No user token, no CSRF, no write rate limit (every user's run comes from the agent's one address).
import { timingSafeEqual } from "node:crypto";
import { and, desc, eq, ne } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { jobs, listingFeedback, searchAgents, users } from "../../db/schema/index.ts";
import { env } from "../../env.ts";
import { notify } from "../../live/notify.ts";
import { enqueue } from "../../queue/boss.ts";
import { excludedTerms } from "./match.ts";
import { BadHit } from "./rules.ts";
import { finderProfile, notWanted, searchProfileMaterial, storeRanked } from "./search.ts";
import { agentMailTask } from "./tasks.ts";

export interface ApiAnswer {
  status: number;
  body: unknown;
  headers: Record<string, string>;
}

const ALLOW = { context: "GET, HEAD, OPTIONS", hits: "POST, OPTIONS" } as const;
export type Callback = keyof typeof ALLOW;

const answer = (kind: Callback, status: number, body: unknown, extra: Record<string, string> = {}): ApiAnswer => ({
  status,
  body,
  headers: { Allow: ALLOW[kind], ...extra },
});

/** DRF's `compare_digest` on the bytes: equal length first, then constant time. */
function sameSecret(token: string, secret: string): boolean {
  const a = Buffer.from(token);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

const HITS_EXPECTED = { detail: "hits: list of jobdata results expected" };

/** A method the callback has no handler for (DRF's 405, in German). */
export function notAllowed(kind: Callback, method: string): ApiAnswer {
  return answer(kind, 405, { detail: `Methode "${method}" nicht erlaubt.` });
}

/**
 * Checks the secret, then reads the body (a JSON parse error is DRF's 400), then the owner. Returns the owner's id or
 * the answer to send instead.
 */
async function admit(
  db: Db,
  kind: Callback,
  request: Request,
): Promise<{ owner: number; body: Record<string, unknown> } | ApiAnswer> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!env.agentSecret || !sameSecret(token, env.agentSecret))
    return answer(kind, 401, { detail: "Falsche Anmeldedaten." }, { "WWW-Authenticate": "Bearer" });
  let body: Record<string, unknown> = {};
  if (kind === "hits") {
    const text = await request.text();
    if (text.trim()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch (error) {
        return answer(kind, 400, { detail: `JSON parse error - ${(error as Error).message}` });
      }
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    }
  }
  const raw = body.owner || new URL(request.url).searchParams.get("owner") || "";
  const owner = String(raw);
  if (/^\d{1,18}$/.test(owner)) {
    const [user] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, Number(owner)), eq(users.isActive, true)));
    if (user) return { owner: user.id, body };
  }
  // The user is gone: the agent keeps running their watch until it is deleted.
  return answer(kind, 404, { detail: "Unknown owner" });
}

/** Titles the agent's model judges listings against: saved jobs and up-votes are liked, down-votes disliked. */
export async function likedAndDisliked(db: Db, userId: number): Promise<{ liked: string[]; disliked: string[] }> {
  const saved = await db
    .select({ title: jobs.title })
    .from(jobs)
    .where(and(eq(jobs.ownerId, userId), ne(jobs.title, "")))
    .orderBy(desc(jobs.updatedAt), desc(jobs.id))
    .limit(40);
  const votes = (vote: number, limit: number) =>
    db
      .select({ title: listingFeedback.title })
      .from(listingFeedback)
      .where(and(eq(listingFeedback.ownerId, userId), eq(listingFeedback.vote, vote)))
      .orderBy(desc(listingFeedback.updatedAt), desc(listingFeedback.id))
      .limit(limit);
  const [up, down] = await Promise.all([votes(1, 20), votes(-1, 20)]);
  return { liked: [...saved, ...up].map((row) => row.title), disliked: down.map((row) => row.title) };
}

/**
 * `GET /api/v1/agent/context?owner=<id>`: what the agent's model may know about the user on each run, the same
 * material the app's own search uses. Without the user's consent to AI matching only the exclusions.
 */
export async function agentContext(db: Db, request: Request): Promise<ApiAnswer> {
  const admitted = await admit(db, "context", request);
  if ("status" in admitted) return admitted;
  const profile = await finderProfile(db, admitted.owner);
  if (!profile.aiMatching)
    return answer("context", 200, { ai_matching: false, excluded_terms: excludedTerms(profile) });
  const material = await searchProfileMaterial(db, admitted.owner, profile);
  const rejected = await notWanted(db, admitted.owner);
  const { liked, disliked } = await likedAndDisliked(db, admitted.owner);
  return answer("context", 200, {
    ai_matching: true,
    excluded_terms: excludedTerms(profile),
    material,
    not_wanted: rejected,
    liked,
    disliked,
  });
}

/**
 * `POST /api/v1/agent/hits` `{owner, watch_id, hits}`: a search agent's scheduled run. Its hits become suggestions
 * like the user's own search, attributed to the watch's record (created on first delivery), with the record's
 * Passung and hand-set filters; all or nothing. New ones reach the user's open pages and may mail at once.
 */
export async function agentHits(db: Db, request: Request): Promise<ApiAnswer> {
  const admitted = await admit(db, "hits", request);
  if ("status" in admitted) return admitted;
  const { owner, body } = admitted;
  const hits = body.hits;
  if (!Array.isArray(hits) || !hits.every((hit) => hit && typeof hit === "object" && !Array.isArray(hit)))
    return answer("hits", 400, HITS_EXPECTED);
  const watch = String(body.watch_id || "");
  let stored: { created: number; agentId: number | null };
  try {
    stored = await db.transaction(async (tx) => {
      // Agents saved before records existed get one on their first delivery.
      let agent = null;
      if (/^\d{1,9}$/.test(watch)) {
        await tx
          .insert(searchAgents)
          .values({ ownerId: owner, watchId: Number(watch) })
          .onConflictDoNothing({ target: [searchAgents.ownerId, searchAgents.watchId] });
        [agent] = await tx
          .select({ id: searchAgents.id, minFit: searchAgents.minFit, hand: searchAgents.hand })
          .from(searchAgents)
          .where(and(eq(searchAgents.ownerId, owner), eq(searchAgents.watchId, Number(watch))));
      }
      const { created } = await storeRanked(tx, owner, hits as Record<string, unknown>[], { agent: agent ?? null });
      if (created) await notify(tx, { userId: owner, topic: "suggestions" });
      return { created, agentId: agent?.id ?? null };
    });
  } catch (error) {
    if (error instanceof BadHit) return answer("hits", 400, HITS_EXPECTED);
    throw error;
  }
  if (stored.created && stored.agentId !== null)
    await enqueue(agentMailTask, { agentId: stored.agentId }, { key: `agent-mail:${stored.agentId}` });
  return answer("hits", 200, { created: stored.created });
}
