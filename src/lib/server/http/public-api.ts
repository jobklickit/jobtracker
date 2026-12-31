// The public API's request cycle (an external
// contract, recorded in tests/fixtures/public-api.json): content negotiation, then authentication (`Token` or
// `Bearer` personal token, else the session), then the method check, then the view; DRF's error shape and headers
// (Allow, Vary), the security headers, and the `Deprecation` marking of the old unversioned paths. Routes stay thin:
// `export const fallback = (event) => serve(event, view)`.
import type { RequestEvent } from "@sveltejs/kit";
import type { Ctx, SessionUser } from "../context.ts";
import { getDb } from "../db/client.ts";
import { NotFoundError, ValidationError } from "../errors.ts";
import { tokenOwner } from "../features/accounts/tokens.ts";
import { ApiError, DRF, drfJson, FieldError, pyJsonError } from "./drf.ts";
import { SECURITY_HEADERS } from "./security.ts";

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface ApiRequest {
  ctx: Ctx;
  params: Record<string, string>;
  /** The parsed body (JSON, form or multipart), `{}` when empty; DRF parses only when a view reads it. */
  data(): Promise<unknown>;
}

/** A view's answer; no `body` means an empty response (204). */
export interface Answer {
  status?: number;
  body?: unknown;
}

export interface View {
  /** DRF's view name and docstring, for OPTIONS. */
  name: string;
  description?: string;
  /** The message of a missing object (`get_object_or_404`: "No Job matches the given query."). */
  notFound?: string;
  methods: Partial<Record<Method, (request: ApiRequest) => Promise<Answer>>>;
  /** DRF's OPTIONS `actions` (the writable fields), when the user may write. */
  actions?: (request: ApiRequest) => Promise<Record<string, unknown> | null>;
}

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const ORDER = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

/** DRF's renderers: JSON, and the browsable API for browsers (answered with JSON here). */
function acceptable(accept: string | null): boolean {
  if (!accept?.trim()) return true;
  return accept.split(",").some((range) => {
    const media = range.split(";")[0]!.trim().toLowerCase();
    return ["*/*", "application/*", "application/json", "text/*", "text/html"].includes(media);
  });
}

/** The /api/v1/ successor of an old path, or null when the path is current. */
export function successor(path: string): string | null {
  let rest: string;
  if (path.startsWith("/api/v1/")) rest = path.slice("/api/v1/".length);
  else if (path.startsWith("/api/")) rest = path.slice("/api/".length);
  else return null;
  if (path.startsWith("/api/v1/")) return null;
  return `/api/v1/${rest}`;
}

/** Marks an old path's answer deprecated and logs it, so the old paths can go once nobody calls them. */
export function markLegacy(request: Request, path: string, response: Response): Response {
  const next = successor(path);
  if (next) {
    console.info(`legacy api ${request.method} ${path} -> ${next} (${response.status})`);
    response.headers.set("Deprecation", "true");
    response.headers.set("Link", `<${next}>; rel="successor-version"`);
  }
  return response;
}

/** The plain 404 page (a path no API route has, e.g. with a trailing slash). */
export function htmlNotFound(): Response {
  return new Response(
    '\n<!doctype html>\n<html lang="en">\n<head>\n  <title>Not Found</title>\n</head>\n<body>\n  <h1>Not Found</h1>' +
      "<p>The requested resource was not found on this server.</p>\n</body>\n</html>\n",
    { status: 404, headers: { "Content-Type": "text/html; charset=utf-8", ...SECURITY_HEADERS } },
  );
}

type Auth = { user: SessionUser; session: boolean } | { error: ApiError; session: boolean } | null;

/** The answer to an MCP-scoped token (new: tokens have a scope, features/accounts/tokens.ts). */
export const MCP_ONLY = "Dieser Token gilt nur für KI-Assistenten (MCP), nicht für die API.";

/**
 * TokenAuthentication with both keywords, then SessionAuthentication (DEFAULT_AUTHENTICATION_CLASSES). A token scoped
 * to MCP is refused with a 403.
 */
async function authenticate(event: Pick<RequestEvent, "request" | "locals">): Promise<Auth> {
  const header = event.request.headers.get("authorization") ?? "";
  // Python's bytes.split(): runs of whitespace.
  const parts = header.split(/[ \t\n\r\v\f]+/).filter(Boolean);
  const keyword = parts[0]?.toLowerCase();
  if (keyword === "token" || keyword === "bearer") {
    const invalid = (message: string) => ({ error: ApiError.detail(401, message), session: false });
    if (parts.length === 1) return invalid(DRF.noCredentials);
    if (parts.length > 2) return invalid(DRF.spaces);
    const owner = await tokenOwner(getDb(), parts[1]!);
    if (!owner) return invalid(DRF.invalidToken);
    if (owner.scope !== "api") return { error: ApiError.detail(403, MCP_ONLY), session: false };
    return { user: owner.user, session: false };
  }
  const user = event.locals.user;
  return user ? { user, session: true } : null;
}

const allowed = (view: View) =>
  ORDER.filter((method) => method === "OPTIONS" || (method === "HEAD" ? !!view.methods.GET : !!view.methods[method]));

function formObject(entries: Iterable<[string, FormDataEntryValue]>): Record<string, string> {
  // A QueryDict's item is the last value of its key.
  const out: Record<string, string> = {};
  for (const [key, value] of entries) if (typeof value === "string") out[key] = value;
  return out;
}

/** DRF's parsers: JSON, form, multipart; an empty body is `{}`. */
async function parseBody(request: Request, raw: string): Promise<unknown> {
  if (raw === "") return {};
  const type = request.headers.get("content-type") ?? "";
  const media = type.split(";")[0]!.trim().toLowerCase();
  if (media === "application/json") {
    const error = pyJsonError(raw);
    if (error) throw ApiError.detail(400, error);
    return JSON.parse(raw) as unknown;
  }
  if (media === "application/x-www-form-urlencoded") return formObject(new URLSearchParams(raw));
  if (media === "multipart/form-data") {
    try {
      return formObject(await new Response(raw, { headers: { "content-type": type } }).formData());
    } catch (error) {
      throw ApiError.detail(400, `Multipart form parse error - ${(error as Error).message}`);
    }
  }
  throw ApiError.detail(415, DRF.unsupportedMedia(type));
}

/** One request through `view`. */
export async function serve(
  event: Pick<RequestEvent, "request" | "locals" | "params" | "url">,
  view: View,
): Promise<Response> {
  const { request } = event;
  // The old router's paths have no trailing slash (routes export trailingSlash "ignore").
  if (event.url.pathname.endsWith("/")) return htmlNotFound();
  const method = request.method.toUpperCase();
  const methods = allowed(view);
  let cookie = UNSAFE.has(method);
  let status = 200;
  let body: unknown;
  const headers = new Headers({ Allow: methods.join(", ") });

  try {
    if (!acceptable(request.headers.get("accept"))) throw ApiError.detail(406, DRF.notAcceptable);
    const auth = await authenticate(event);
    if (auth?.session !== false) cookie = true;
    if (auth === null) {
      headers.set("WWW-Authenticate", "Token");
      throw ApiError.detail(401, DRF.notAuthenticated);
    }
    if ("error" in auth) {
      if (auth.error.status === 401) headers.set("WWW-Authenticate", "Token");
      throw auth.error;
    }
    // Writes with the session need a CSRF token, which this app does not hand out.
    if (auth.session && UNSAFE.has(method)) throw ApiError.detail(403, DRF.csrf);
    let raw: Promise<string> | undefined;
    const apiRequest: ApiRequest = {
      ctx: { db: getDb(), user: auth.user },
      params: event.params as Record<string, string>,
      data: async () => parseBody(request, await (raw ??= request.text())),
    };
    if (method === "OPTIONS") {
      body = {
        name: view.name,
        description: view.description ?? "",
        renders: ["application/json", "text/html"],
        parses: ["application/json", "application/x-www-form-urlencoded", "multipart/form-data"],
      };
      const actions = await view.actions?.(apiRequest).catch((error: unknown) => {
        if (error instanceof NotFoundError) return null;
        throw error;
      });
      if (actions) (body as Record<string, unknown>).actions = actions;
    } else {
      const handler = view.methods[(method === "HEAD" ? "GET" : method) as Method];
      if (!handler) throw ApiError.detail(405, DRF.methodNotAllowed(method));
      const answer = await handler(apiRequest);
      status = answer.status ?? 200;
      body = answer.body;
    }
  } catch (error) {
    if (error instanceof ApiError) [status, body] = [error.status, error.body];
    else if (error instanceof FieldError) [status, body] = [400, error.detail];
    else if (error instanceof ValidationError) [status, body] = [400, Object.values(error.fields).flat()];
    else if (error instanceof NotFoundError) [status, body] = [404, { detail: view.notFound ?? DRF.notFound }];
    else throw error;
  }

  headers.set("Vary", cookie ? "Accept, Cookie" : "Accept");
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  if (body !== undefined) headers.set("Content-Type", "application/json");
  const text = body === undefined || method === "HEAD" ? null : drfJson(body);
  return markLegacy(request, event.url.pathname, new Response(text, { status, headers }));
}

/** A route's handlers: every method goes through `serve` (SvelteKit sends methods without a handler to `fallback`). */
export function route(view: View) {
  return { fallback: (event: RequestEvent) => serve(event, view) };
}
