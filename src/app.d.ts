import type { SessionUser } from "#lib/server/context.ts";

declare global {
  namespace App {
    interface Locals {
      /** The signed-in user, or null. Set by `hooks.server.ts` from the session cookie (better-auth). */
      user: SessionUser | null;
      /** The current session's token, e.g. to keep this browser signed in when ending the user's other sessions. */
      session: { token: string } | null;
    }
  }
}

export {};
