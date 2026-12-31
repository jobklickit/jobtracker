// Signing in and out. better-auth checks the
// password and owns the session cookie; this module decides what the form accepts, which message a failure shows and
// where the browser goes next.
import type { Cookies } from "@sveltejs/kit";
import { APIError } from "better-auth/api";
import { eq } from "drizzle-orm";
import { loginSchema } from "../../../schemas/auth.ts";
import { getAuth } from "../../auth.ts";
import type { SessionUser } from "../../context.ts";
import type { Db } from "../../db/client.ts";
import { profiles } from "../../db/schema/index.ts";
import { parse, ValidationError } from "../../errors.ts";
import { upgradePasswordHash } from "./credentials.ts";
import { localPath } from "../../http/paths.ts";

/** One message for every failure: it does not tell whether the address has an account. */
export const LOGIN_FAILED = "E-Mail oder Passwort stimmt nicht.";

/** The signed-in user and session token behind the request's cookie, or null (unknown, expired, deactivated). */
export async function currentSession(headers: Headers): Promise<{ user: SessionUser; token: string } | null> {
  const result = await getAuth().api.getSession({ headers });
  if (!result || result.user.isActive === false) return null;
  const { user, session } = result;
  return {
    token: session.token,
    user: {
      id: Number(user.id),
      email: user.email,
      firstName: user.name,
      isStaff: user.isStaff === true,
    },
  };
}

/** `next` only when it stays on this site: a local path, or an absolute URL with this origin. */
export function safeNext(next: string, origin: string): string {
  if (!next) return "";
  // A local path: no `//host`, `/\\host`, or tabs and line breaks a browser would drop (`/\t/host`).
  if (next.startsWith("/")) return localPath(next);
  try {
    const url = new URL(next);
    return url.origin === origin ? `${url.pathname}${url.search}${url.hash}` : "";
  } catch {
    return "";
  }
}

/**
 * Checks the credentials and starts a session. Returns where to go: a safe `next`, else onboarding while it is
 * unfinished, else the start page. The response headers carry the session cookie (copied onto SvelteKit's cookies
 * inside a request). A PBKDF2 hash is upgraded on the way.
 */
export async function signIn(db: Db, input: unknown, { headers, origin }: { headers: Headers; origin: string }) {
  const values = parse(loginSchema, input);
  const api = getAuth().api;
  let result;
  try {
    result = await api.signInEmail({
      body: { email: values.username, password: values.password },
      headers,
      returnHeaders: true,
    });
  } catch (err) {
    if (err instanceof APIError) throw ValidationError.of("__all__", LOGIN_FAILED);
    throw err;
  }
  if (!result.response) throw ValidationError.of("__all__", LOGIN_FAILED);
  const userId = Number(result.response.user.id);
  await upgradePasswordHash(db, userId, values.password);

  let target = safeNext(values.next, origin);
  if (!target) {
    const [profile] = await db
      .select({ step: profiles.onboardingStep })
      .from(profiles)
      .where(eq(profiles.userId, userId));
    target = profile && profile.step < 5 ? "/onboarding" : "/";
  }
  return { userId, target, headers: result.headers };
}

/** Ends the request's session; the returned headers clear the cookies (also when there was no session). */
export async function signOut(headers: Headers): Promise<Headers | null> {
  try {
    const result = await getAuth().api.signOut({ headers, returnHeaders: true });
    return result.headers;
  } catch (err) {
    if (err instanceof APIError) return null;
    throw err;
  }
}

/** Clears better-auth's cookies (`jk.*`, `__Secure-jk.*`), e.g. after the account and its sessions were deleted. */
export function clearSessionCookies(cookies: Cookies): void {
  for (const { name } of cookies.getAll()) if (/^(__Secure-)?jk\./.test(name)) cookies.delete(name, { path: "/" });
}
