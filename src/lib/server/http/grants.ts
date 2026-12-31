// What a signed-out browser is allowed to do next, remembered between requests in one signed cookie: the
// invitation link it came through.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Cookies } from "@sveltejs/kit";
import { env } from "../env.ts";

export interface Grants {
  /** The user whose invitation link (/invite/<key>) this browser came through. */
  inviter?: { id: number; key: string };
}

const COOKIE = "grants";
const MAX_AGE = 14 * 24 * 60 * 60;

function sign(payload: string): string {
  return createHmac("sha256", `grants:${env.secretKey}`).update(payload).digest("base64url");
}

export function readGrants(cookies: Cookies): Grants {
  const raw = cookies.get(COOKIE);
  if (!raw) return {};
  const [payload, signature] = raw.split(".");
  if (!payload || !signature) return {};
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return {};
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Grants;
  } catch {
    return {};
  }
}

export function writeGrants(cookies: Cookies, grants: Grants): void {
  if (!Object.keys(grants).length) {
    cookies.delete(COOKIE, { path: "/" });
    return;
  }
  const payload = Buffer.from(JSON.stringify(grants)).toString("base64url");
  cookies.set(COOKIE, `${payload}.${sign(payload)}`, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: env.secureCookies,
    maxAge: MAX_AGE,
  });
}
