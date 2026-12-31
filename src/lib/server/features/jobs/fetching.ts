// Bounded public-page capture. No cookies, proxy, JavaScript or login sessions. The host is
// resolved once, every address checked, and the connection goes to the checked address itself (no second lookup, so
// no DNS rebinding), with the original host for TLS verification and the Host header. Redirects are checked again.
import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import { extractPage, NoReadableText, type Capture } from "./extract.ts";

const MAX_BYTES = 2 * 1024 * 1024;
const SOCKET_TIMEOUT = 8_000;
const TOTAL_TIMEOUT = 25_000;
const MAX_REDIRECTS = 5;
const GLOBAL_UNICAST_V6 = ipaddr.parseCIDR("2000::/3");

/** A short, user-facing reason why the capture failed. */
export class FetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FetchError";
  }
}

/** The source explicitly answered 404 or 410. */
export class ListingUnavailable extends FetchError {}

const MESSAGES = {
  invalid: "Ungültiger Link.",
  notPublic: "Nur öffentliche HTTP- und HTTPS-Links ohne Zugangsdaten sind möglich.",
  notFound: "Die Adresse konnte nicht gefunden werden.",
  internal: "Lokale oder interne Adressen können nicht importiert werden.",
  redirects: "Die Seite leitet zu oft oder ohne Ziel weiter.",
  browserOnly:
    "Diese Seite lässt sich nur im Browser öffnen. Speichere sie mit der Browser-Erweiterung oder füge den Anzeigentext ein.",
  unavailable: (status: number) => `Die Stellenanzeige ist nicht mehr verfügbar (HTTP ${status}).`,
  status: (status: number) => `Die Seite konnte nicht abgerufen werden (HTTP ${status}). Bitte den Text einfügen.`,
  notHtml: "Der Link führt nicht zu einer HTML-Seite. Bitte den Anzeigentext einfügen.",
  encoding: "Die Seite verwendet eine nicht unterstützte Komprimierung. Bitte den Text einfügen.",
  tooLarge: "Die Seite ist zu groß. Bitte den Anzeigentext einfügen.",
  slow: "Die Seite antwortet zu langsam. Bitte erneut versuchen oder den Text einfügen.",
  unreachable: "Die Seite konnte nicht erreicht oder gelesen werden. Bitte erneut versuchen oder den Text einfügen.",
} as const;

/** Whether an address may be fetched: globally routable unicast; IPv6 only in 2000::/3, without 6to4 and Teredo. */
export function isPublicAddress(address: string): boolean {
  let ip: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    ip = ipaddr.parse(address);
  } catch {
    return false;
  }
  if (ip.kind() === "ipv4") return ip.range() === "unicast";
  // Named ranges (unique local, link local, IPv4-mapped, 6to4, Teredo, documentation, …) are never "unicast".
  return ip.range() === "unicast" && ip.match(GLOBAL_UNICAST_V6);
}

export interface FetchOptions {
  /** All addresses of a host; the system resolver by default. */
  resolve?: (host: string) => Promise<string[]>;
  /** The address check; tests allow the loopback server. */
  isAllowed?: (address: string) => boolean;
  /** Tests only: connect to this port instead of the URL's default port. */
  port?: number;
}

async function systemResolve(host: string): Promise<string[]> {
  const addresses = await lookup(host, { all: true, verbatim: true });
  return addresses.map((entry) => entry.address);
}

interface Target {
  url: URL;
  host: string;
  address: string;
}

/** Validates `raw` and resolves it to a checked address. */
export async function publicTarget(raw: string, options: FetchOptions = {}): Promise<Target> {
  // eslint-disable-next-line no-control-regex
  if (raw.length > 2000 || /[\x00-\x1f\x7f]/.test(raw) || raw.includes("\\")) throw new FetchError(MESSAGES.invalid);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchError(MESSAGES.invalid);
  }
  // The URL parser already applied IDNA; `port` is empty for the scheme's default port.
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    !host ||
    url.username ||
    url.password ||
    host.includes("%") ||
    url.port !== ""
  )
    throw new FetchError(MESSAGES.notPublic);
  const addresses = await (options.resolve ?? systemResolve)(host);
  if (!addresses.length) throw new FetchError(MESSAGES.notFound);
  const allowed = options.isAllowed ?? isPublicAddress;
  if (!addresses.every(allowed)) throw new FetchError(MESSAGES.internal);
  // IPv4 first: Bun may list IPv6 first on a machine without an IPv6 route, and only one address is tried.
  return { url, host, address: addresses.find((address) => isIP(address) === 4) ?? addresses[0]! };
}

interface Response {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: http.IncomingMessage;
}

function request(target: Target, signal: AbortSignal, port?: number): Promise<Response> {
  const secure = target.url.protocol === "https:";
  return new Promise((resolve, reject) => {
    const req = (secure ? https : http).request(
      {
        host: target.address,
        port: port ?? (secure ? 443 : 80),
        path: `${target.url.pathname || "/"}${target.url.search}`,
        method: "GET",
        // SNI and certificate check against the original host (an IP literal gets no SNI).
        ...(secure && !isIP(target.host) ? { servername: target.host } : {}),
        headers: {
          Host: target.url.host,
          "User-Agent": "Jobklick/1.0 (job listing import)",
          Accept: "text/html,application/xhtml+xml",
          "Accept-Encoding": "identity",
        },
        agent: false,
        timeout: SOCKET_TIMEOUT,
        signal,
      },
      (res) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res }),
    );
    req.on("timeout", () => req.destroy(new Error("socket timeout")));
    req.on("error", reject);
    req.end();
  });
}

async function readBody(body: http.IncomingMessage): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += (chunk as Buffer).length;
    if (size > MAX_BYTES) {
      body.destroy();
      throw new FetchError(MESSAGES.tooLarge);
    }
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

function decode(bytes: Uint8Array, contentType: string): string {
  const charset = /;\s*charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType)?.[1]?.toLowerCase() ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

async function fetchOnce(start: string, signal: AbortSignal, options: FetchOptions): Promise<Capture> {
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const target = await publicTarget(url, options);
    const response = await request(target, signal, options.port);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      response.body.resume();
      const location = response.headers.location;
      if (!location || hop === MAX_REDIRECTS) throw new FetchError(MESSAGES.redirects);
      try {
        url = new URL(location, target.url).href;
      } catch {
        throw new FetchError(MESSAGES.invalid);
      }
      continue;
    }
    try {
      // Bot protection (Indeed, LinkedIn, …): only a real browser gets the page.
      if ([401, 403, 429].includes(response.status)) throw new FetchError(MESSAGES.browserOnly);
      if (response.status === 404 || response.status === 410)
        throw new ListingUnavailable(MESSAGES.unavailable(response.status));
      if (response.status !== 200) throw new FetchError(MESSAGES.status(response.status));
      const contentType = response.headers["content-type"] ?? "";
      const type = contentType.split(";")[0]!.trim().toLowerCase();
      if (type !== "text/html" && type !== "application/xhtml+xml") throw new FetchError(MESSAGES.notHtml);
      if ((response.headers["content-encoding"] ?? "identity").toLowerCase() !== "identity")
        throw new FetchError(MESSAGES.encoding);
      const html = decode(await readBody(response.body), contentType);
      return extractPage(html, target.url.href);
    } finally {
      response.body.destroy();
    }
  }
  throw new FetchError(MESSAGES.redirects);
}

/** Fetches a listing page. Throws FetchError (ListingUnavailable for 404/410) with a message for the user. */
export async function fetchPage(url: string, options: FetchOptions = {}): Promise<Capture> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The whole fetch, DNS included, is bounded: the lookup itself cannot be aborted, so the timer races it.
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new FetchError(MESSAGES.slow));
    }, TOTAL_TIMEOUT);
  });
  try {
    return await Promise.race([fetchOnce(url, controller.signal, options), deadline]);
  } catch (error) {
    if (error instanceof FetchError) throw error;
    if (error instanceof NoReadableText) throw new FetchError(error.message);
    throw new FetchError(MESSAGES.unreachable);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
