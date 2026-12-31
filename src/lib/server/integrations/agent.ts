// The job agent: saved job-database searches it runs on a schedule ("Suchagenten"). Its
// hits come back to /api/v1/agent/hits. One secret both ways: sent here as Bearer, checked on its callbacks. Without
// AGENT_SECRET there are no search agents. 5 s timeout: the finder lists the watches on every page load. HTTP errors
// reach the caller as `HttpError` (a 400 containing "at most" is its per-user limit).
import { env } from "../env.ts";
import { HttpError, pyUrlencode } from "./http.ts";

/** A watch as the agent lists it; times are Unix seconds. */
export interface AgentWatch {
  id: number;
  name: string;
  brief?: string;
  query: string;
  every_hours: number;
  created_at?: number | null;
  last_run?: number | null;
  last_count?: number | null;
  last_error?: string | null;
}

/** Tests swap `fetch` for a fake. */
export const agentClient = {
  fetch: ((input, init) => fetch(input, init)) as typeof fetch,
  timeoutMs: 5_000,
};

export function agentEnabled(): boolean {
  return Boolean(env.agentSecret);
}

async function call<T>(method: string, path: string, owner: number, body?: unknown): Promise<T> {
  const url = `${env.agentUrl}${path}?${pyUrlencode({ owner })}`;
  const response = await agentClient.fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${env.agentSecret}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": "jobklick.it",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(agentClient.timeoutMs),
  });
  const text = await response.text();
  if (!response.ok) throw new HttpError(response.status, text);
  return JSON.parse(text) as T;
}

export async function listWatches(owner: number): Promise<AgentWatch[]> {
  return (await call<{ watches: AgentWatch[] }>("GET", "/watches", owner)).watches;
}

/**
 * `query`: the job database's query string, as the finder puts it in its URL. `brief`: the user's own words; the
 * agent's model widens the search and judges hits by them.
 */
export function addWatch(owner: number, name: string, query: string, everyHours: number, brief = "") {
  return call<Partial<AgentWatch>>("POST", "/watches", owner, {
    owner: String(owner),
    name,
    brief,
    query,
    every_hours: everyHours,
  });
}

export async function removeWatch(owner: number, watchId: number): Promise<void> {
  await call("DELETE", `/watches/${Math.trunc(watchId)}`, owner);
}
