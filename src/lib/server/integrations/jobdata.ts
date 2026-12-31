// The job database: Entdecken's searches and job details over its API. Header
// `X-API-Key`, `User-Agent: jobklick.it` (Cloudflare in front of it blocks unknown clients), 10 s timeout. HTTP
// errors reach the caller as `HttpError` (401/404/422/429); without JOBDATA_API_KEY every call fails.
import { env } from "../env.ts";
import { HttpError, pyUrlencode, type Params } from "./http.ts";

/** One hit of `GET /api/v1/search` as the finder reads it; jobdata sends more. */
export type JobdataHit = Record<string, unknown>;

export interface SearchAnswer {
  results: JobdataHit[];
  candidate_count: number;
  has_more?: boolean;
  hints?: string[];
  page?: number;
}

export interface Attribute {
  code: string;
  group?: string;
  label: string;
}

/** Tests swap `fetch` for a fake; `catalogTtlMs` 0 turns the catalogue cache off. */
export const jobdataClient = {
  fetch: ((input, init) => fetch(input, init)) as typeof fetch,
  timeoutMs: 10_000,
  catalogTtlMs: 6 * 3600 * 1000,
};

async function get<T>(path: string, params?: Params): Promise<T> {
  const key = env.jobdataApiKey;
  if (!key) throw new Error("JOBDATA_API_KEY is not set");
  const query = params ? pyUrlencode(params) : "";
  const url = `${env.jobdataUrl}${path}${query ? `?${query}` : ""}`;
  const response = await jobdataClient.fetch(url, {
    headers: { "X-API-Key": key, Accept: "application/json", "User-Agent": "jobklick.it" },
    signal: AbortSignal.timeout(jobdataClient.timeoutMs),
  });
  const body = await response.text();
  if (!response.ok) throw new HttpError(response.status, body);
  return JSON.parse(body) as T;
}

/** `GET /api/v1/search`: `q` first (empty when not given), then the filters; lists repeat their parameter. */
export function search(query: Params): Promise<SearchAnswer> {
  const { q = "", ...rest } = query;
  return get<SearchAnswer>("/api/v1/search", { q, ...rest });
}

export function job(id: string): Promise<Record<string, unknown>> {
  return get(`/api/v1/jobs/${encodeURIComponent(id)}`);
}

let cached: { at: number; catalog: Attribute[] } | undefined;

/** `GET /api/v1/attributes`: the codes search's `attributes=` accepts. Cached per process; a failure is not cached. */
export async function attributes(now = Date.now()): Promise<Attribute[]> {
  const ttl = jobdataClient.catalogTtlMs;
  if (ttl && cached && now - cached.at < ttl) return cached.catalog;
  const catalog = await get<Attribute[]>("/api/v1/attributes");
  if (ttl) cached = { at: now, catalog };
  return catalog;
}

/** Forgets the cached catalogue (tests). */
export function clearCatalog(): void {
  cached = undefined;
}
