// Authentication by better-auth: sign-in (e-mail + password), the session cookie, sessions, sign-out.
// Its HTTP endpoints are not mounted: pages call `auth.api.*` from their form actions, so the only ways in are our
// own routes. Creating accounts stays our command (registration checks the invitation), so better-auth's sign-up is disabled.
//
// The tables are ours (src/lib/server/db/schema/accounts.ts), mapped below; ids are serial integers, which better-auth
// hands out as strings. Passwords are hashed by passwords.ts (Argon2id; older PBKDF2 hashes are still verified).
// Password reset and e-mail verification are checked by better-auth through our own pages (features/accounts/
// recovery.ts); the worker makes their tokens (reset-tokens.ts, verification.ts) without loading this module.
import { getRequestEvent } from "$app/server";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { sveltekitCookies } from "better-auth/svelte-kit";
import { eq } from "drizzle-orm";
import { getDb } from "./db/client.ts";
import { authAccounts, sessions, users, verifications } from "./db/schema/index.ts";
import { env } from "./env.ts";
import { hashResetIdentifier, RESET_PREFIX } from "./features/accounts/reset-tokens.ts";
import { hashPassword, verifyPassword } from "./features/accounts/passwords.ts";

/** Sessions last two weeks and are extended once a day while in use. */
export const SESSION_DAYS = 14;

function currentEvent() {
  // Outside a request (tests, scripts) there is no cookie jar: cookies then only come back as response headers.
  try {
    return getRequestEvent();
  } catch {
    return undefined;
  }
}

async function isActive(userId: number): Promise<boolean> {
  const [row] = await getDb().select({ isActive: users.isActive }).from(users).where(eq(users.id, userId));
  return row?.isActive ?? false;
}

function createAuth() {
  const db = getDb();
  return betterAuth({
    appName: "jobklick.it",
    secret: env.secretKey,
    baseURL: env.appSiteUrl,
    telemetry: { enabled: false },
    // Rate limits come with phase 11 (hardening), for every sensitive route at once.
    rateLimit: { enabled: false },
    database: drizzleAdapter(db, {
      provider: "pg",
      // `authAccount`: the adapter names a joined list by its model plus "s" (usersRelations.authAccounts).
      schema: { users, sessions, authAccount: authAccounts, verifications },
      transaction: true,
    }),
    user: {
      modelName: "users",
      fields: { name: "firstName" },
      additionalFields: {
        isStaff: { type: "boolean", input: false, required: false },
        isActive: { type: "boolean", input: false, required: false },
      },
    },
    session: {
      modelName: "sessions",
      expiresIn: SESSION_DAYS * 24 * 60 * 60,
      updateAge: 24 * 60 * 60,
    },
    account: { modelName: "authAccount" },
    verification: {
      modelName: "verifications",
      // A reset token is stored only as its hash (reset-tokens.ts); other values stay as better-auth writes them.
      storeIdentifier: { default: "plain", overrides: { [RESET_PREFIX]: { hash: hashResetIdentifier } } },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      // The password rules (passwords.ts) are checked by our commands before a password is ever set.
      minPasswordLength: 1,
      maxPasswordLength: 4096,
      password: {
        hash: hashPassword,
        verify: ({ hash, password }) => verifyPassword(password, hash),
      },
      // "Passwort vergessen?": the worker issues the link (reset-tokens.ts), resetPassword spends it (recovery.ts). A
      // reset signs the user out everywhere; API and MCP tokens stay valid (on purpose, as for a password
      // change: a token is revoked on its own).
      revokeSessionsOnPasswordReset: true,
    },
    advanced: {
      cookiePrefix: "jk",
      useSecureCookies: env.secureCookies,
      // Related rows in one query (the relations at the end of db/schema/accounts.ts).
      database: { generateId: "serial", joins: true },
    },
    databaseHooks: {
      session: {
        create: {
          // A deactivated account cannot sign in. IP address and
          // browser are not kept with the session: the privacy notice promises them only in 7-day server logs.
          async before(session) {
            if (!(await isActive(Number(session.userId)))) return false;
            return { data: { ...session, ipAddress: null, userAgent: null } };
          },
          async after(session) {
            await db
              .update(users)
              .set({ lastLogin: new Date() })
              .where(eq(users.id, Number(session.userId)));
          },
        },
      },
    },
    plugins: [
      // Must stay last: copies the session cookie better-auth sets onto SvelteKit's cookie jar.
      sveltekitCookies(currentEvent as () => ReturnType<typeof getRequestEvent>),
    ],
  });
}

let instance: ReturnType<typeof createAuth> | undefined;

export function getAuth() {
  instance ??= createAuth();
  return instance;
}

export type Auth = ReturnType<typeof createAuth>;
