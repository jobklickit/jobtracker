// The calendar subscription link `/kalender/<token>.ics`. The token is
// `<user id>:<feed version hex>:<signature>`; its format is fixed, so links in users' calendar apps keep working. Rotating `users.calendar_feed_version` invalidates the link.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../../env.ts";

const SALT = "calendar-feed";

/** HMAC-SHA256 of the value, keyed by SHA-256(salt + "signer" + secret), as unpadded url-safe base64. */
function signature(value: string): string {
  const key = createHash("sha256").update(`${SALT}signer${env.secretKey}`).digest();
  return createHmac("sha256", key).update(value).digest("base64url");
}

/** The feed version as 32 lower-case hex digits, without dashes. */
function hex(version: string): string {
  return version.replaceAll("-", "").toLowerCase();
}

/** The signed token for a user's current feed version. */
export function feedToken(userId: number, version: string): string {
  const value = `${userId}:${hex(version)}`;
  return `${value}:${signature(value)}`;
}

/** The user id and feed version a token was signed for, or null for a forged or malformed one. */
export function readFeedToken(token: string): { userId: number; version: string } | null {
  const cut = token.lastIndexOf(":");
  if (cut < 0) return null;
  const value = token.slice(0, cut);
  const given = Buffer.from(token.slice(cut + 1));
  const expected = Buffer.from(signature(value));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const [userId, version] = value.split(":");
  if (!userId || !/^\d{1,19}$/.test(userId) || !version || !/^[0-9a-f]{32}$/.test(version)) return null;
  return { userId: Number(userId), version };
}
