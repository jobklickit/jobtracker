// Canonical job URLs. The results must stay byte-identical, so
// canonical URLs already stored keep deduplicating; tests/fixtures/canonical-urls.json holds the test vectors.

const TRACKING_PARAMS = new Set(["trk", "refid", "trackingid", "ref", "src", "source", "gclid", "fbclid"]);
const SCHEME_CHARS = /^[A-Za-z][A-Za-z0-9+.-]*$/;

interface Parts {
  scheme: string;
  netloc: string;
  path: string;
  query: string;
}

/** urllib.parse.urlsplit (without the fragment, which normalisation drops). */
function urlsplit(url: string): Parts {
  // Python strips C0 control characters and spaces at both ends, and removes tab/CR/LF anywhere.
  let rest = url.replace(/[\t\r\n]/g, "");
  let scheme = "";
  const colon = rest.indexOf(":");
  if (colon > 0 && SCHEME_CHARS.test(rest.slice(0, colon))) {
    scheme = rest.slice(0, colon).toLowerCase();
    rest = rest.slice(colon + 1);
  }
  let netloc = "";
  if (rest.startsWith("//")) {
    const end = rest.slice(2).search(/[/?#]/);
    netloc = end === -1 ? rest.slice(2) : rest.slice(2, end + 2);
    rest = end === -1 ? "" : rest.slice(end + 2);
  }
  const hash = rest.indexOf("#");
  if (hash !== -1) rest = rest.slice(0, hash);
  const question = rest.indexOf("?");
  return {
    scheme,
    netloc,
    path: question === -1 ? rest : rest.slice(0, question),
    query: question === -1 ? "" : rest.slice(question + 1),
  };
}

/** urllib.parse.unquote_plus with errors="replace". */
function unquotePlus(value: string): string {
  const spaced = value.replaceAll("+", " ");
  const bytes: number[] = [];
  for (let i = 0; i < spaced.length; i++) {
    const hex = spaced.slice(i + 1, i + 3);
    if (spaced[i] === "%" && /^[0-9A-Fa-f]{2}$/.test(hex)) {
      bytes.push(Number.parseInt(hex, 16));
      i += 2;
    } else bytes.push(...new TextEncoder().encode(spaced[i]!));
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(bytes));
}

/** urllib.parse.quote_plus (safe="", always-safe letters, digits and "_.-~"). */
function quotePlus(value: string): string {
  let out = "";
  for (const byte of new TextEncoder().encode(value)) {
    const char = String.fromCharCode(byte);
    if (/[A-Za-z0-9_.~-]/.test(char)) out += char;
    else if (char === " ") out += "+";
    else out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/** urllib.parse.parse_qsl defaults: "&"-separated, pairs without "=" or with an empty value dropped. */
function parseQsl(query: string): [string, string][] {
  const pairs: [string, string][] = [];
  for (const item of query.split("&")) {
    const eq = item.indexOf("=");
    if (!item || eq === -1) continue;
    const value = item.slice(eq + 1);
    if (!value) continue;
    pairs.push([unquotePlus(item.slice(0, eq)), unquotePlus(value)]);
  }
  return pairs;
}

function compare(a: [string, string], b: [string, string]): number {
  // Python compares str by code point; JS `<` compares UTF-16 units, which differs only beyond the BMP.
  const ka = [...a[0]].map((c) => c.codePointAt(0)!);
  const kb = [...b[0]].map((c) => c.codePointAt(0)!);
  for (let i = 0; i < Math.min(ka.length, kb.length); i++) if (ka[i] !== kb[i]) return ka[i]! - kb[i]!;
  if (ka.length !== kb.length) return ka.length - kb.length;
  return a[1] === b[1] ? 0 : compare([a[1], ""], [b[1], ""]);
}

function hasApplicationDialog(parts: Parts): boolean {
  // This site's dialog only opens the application overlay; the vacancy ID stays in the path.
  const host = parts.netloc
    .toLowerCase()
    .replace(/^[^@]*@/, "")
    .replace(/:\d*$/, "");
  return (
    (host === "schwarz-digits.de" || host === "www.schwarz-digits.de") &&
    /^\/jobsearch\/hr\/[^/]+-GT\d+\/?$/.test(parts.path)
  );
}

function urlunsplit(parts: Parts): string {
  let url = parts.scheme ? `${parts.scheme}:` : "";
  if (parts.netloc || parts.scheme === "http" || parts.scheme === "https")
    url += `//${parts.netloc}${parts.path && !parts.path.startsWith("/") ? "/" : ""}`;
  url += parts.path;
  if (parts.query) url += `?${parts.query}`;
  return url;
}

/** Scheme and host lower-cased, trailing slash and fragment dropped, query sorted without tracking parameters. */
export function normalizeUrl(url: string): string {
  const parts = urlsplit(url.trim());
  const dialog = hasApplicationDialog(parts);
  const query = parseQsl(parts.query).filter(
    ([key, value]) =>
      !key.toLowerCase().startsWith("utm_") &&
      !TRACKING_PARAMS.has(key.toLowerCase()) &&
      !(dialog && key === "dialog" && value === "rocketapply"),
  );
  query.sort(compare);
  return urlunsplit({
    scheme: parts.scheme,
    netloc: parts.netloc.toLowerCase(),
    path: parts.path.replace(/\/+$/, "") || "/",
    query: query.map(([key, value]) => `${quotePlus(key)}=${quotePlus(value)}`).join("&"),
  });
}

/** The canonical URL plus variants stored before a normalisation rule existed (lookups match all of them). */
export function urlAliases(url: string): string[] {
  const canonical = normalizeUrl(url);
  const parts = urlsplit(canonical);
  const aliases = [canonical];
  const query = parseQsl(parts.query);
  if (hasApplicationDialog(parts) && !query.some(([key]) => key === "dialog")) {
    const withDialog = [...query, ["dialog", "rocketapply"] as [string, string]].sort(compare);
    aliases.push(
      urlunsplit({ ...parts, query: withDialog.map(([k, v]) => `${quotePlus(k)}=${quotePlus(v)}`).join("&") }),
    );
  }
  return aliases;
}

/** The listing's host without "www.", for display. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
