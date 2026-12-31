// Signed tokens: JSON, a timestamp and an HMAC-SHA256 with APP_SECRET_KEY. The format is fixed: links in mails
// already sent carry such tokens and must keep resolving. The weekly
// review and daily digest unsubscribe links use it now; the search-agent unsubscribe link (salt
// "jobs.agent_unsubscribe") uses the same scheme.
//
//   token = "<base64url(JSON)>:<base62(unix seconds)>:<base64url(HMAC)>"
//
// `loads` never checks the age, like the old views (`signing.loads(token, salt=…)` without `max_age`).
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { inflateSync } from "node:zlib";
import { env } from "../../env.ts";

const SEP = ":";
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** HMAC-SHA256 of the value, keyed by SHA-256(salt + "signer" + secret), as unpadded url-safe base64. */
function signature(value: string, salt: string): string {
  const key = createHash("sha256").update(`${salt}signer${env.secretKey}`).digest();
  return createHmac("sha256", key).update(value).digest("base64url");
}

function b62encode(value: number): string {
  if (value === 0) return "0";
  let rest = value;
  let out = "";
  while (rest > 0) {
    out = BASE62[rest % 62] + out;
    rest = Math.floor(rest / 62);
  }
  return out;
}

/** Python's `json.dumps(value, separators=(",", ":"))`: ASCII only, other characters as \uXXXX. */
function pythonJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\u0080-￿]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/** "<value>:<signature>". */
export function sign(value: string, salt: string): string {
  return `${value}${SEP}${signature(value, salt)}`;
}

/** The value of a signed text, or null for a forged or malformed one. */
export function unsign(signed: string, salt: string): string | null {
  const cut = signed.lastIndexOf(SEP);
  if (cut < 0) return null;
  const value = signed.slice(0, cut);
  const given = Buffer.from(signed.slice(cut + 1));
  const expected = Buffer.from(signature(value, salt));
  return given.length === expected.length && timingSafeEqual(given, expected) ? value : null;
}

/** `signing.dumps(value, salt=salt)` at `now`. */
export function dumps(value: unknown, salt: string, now = new Date()): string {
  const payload = Buffer.from(pythonJson(value), "latin1").toString("base64url");
  return sign(`${payload}${SEP}${b62encode(Math.floor(now.getTime() / 1000))}`, salt);
}

/** `signing.loads(token, salt=salt)`: the signed value, or undefined for a forged or malformed token. */
export function loads(token: string, salt: string): unknown {
  const stamped = unsign(token, salt);
  const cut = stamped?.lastIndexOf(SEP) ?? -1;
  if (stamped === null || cut < 0) return undefined;
  let payload = stamped.slice(0, cut);
  const compressed = payload.startsWith(".");
  if (compressed) payload = payload.slice(1);
  try {
    let data = Buffer.from(payload, "base64url");
    if (compressed) data = inflateSync(data);
    return JSON.parse(data.toString("latin1"));
  } catch {
    return undefined;
  }
}
