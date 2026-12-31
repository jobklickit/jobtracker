// Helpers shared by the clients of external services (the job database, the job agent).

/** Query parameters as Python's `urlencode(params, doseq=True)` takes them: lists repeat their key. */
export type Params = Record<string, unknown>;

/** A non-2xx answer: the status and the body, for the caller to read. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`HTTP ${status}`);
    this.name = "HttpError";
  }
}

/** Python's `quote_plus`: only letters, digits and `_.-~` stay, a space becomes `+`. */
export function quotePlus(value: string): string {
  return encodeURIComponent(value)
    .replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%7E/g, "~")
    .replace(/%20/g, "+");
}

/** Python's `str()` of a JSON value, as `urlencode` writes it. */
function pyStr(value: unknown): string {
  if (value === true) return "True";
  if (value === false) return "False";
  if (value === null || value === undefined) return "None";
  return String(value);
}

/** Python's `urlencode(params, doseq=True)`, byte for byte: the query strings the old app built and stored. */
export function pyUrlencode(params: Params): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) for (const item of value) parts.push(`${quotePlus(key)}=${quotePlus(pyStr(item))}`);
    else parts.push(`${quotePlus(key)}=${quotePlus(pyStr(value))}`);
  }
  return parts.join("&");
}

/** Python's `parse_qs(text)`: `&`-separated pairs, blank values and pairs without `=` dropped, `+` as a space. */
export function parseQs(text: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const pair of text.split("&")) {
    const cut = pair.indexOf("=");
    if (cut < 0) continue;
    const decode = (part: string) => {
      const plus = part.replaceAll("+", " ");
      try {
        return decodeURIComponent(plus);
      } catch {
        return plus.replace(/%[0-9A-Fa-f]{2}/g, (hex) => {
          try {
            return decodeURIComponent(hex);
          } catch {
            return hex;
          }
        });
      }
    };
    const name = decode(pair.slice(0, cut));
    const value = decode(pair.slice(cut + 1));
    if (!value) continue;
    (out[name] ??= []).push(value);
  }
  return out;
}
