import type { Actions } from "./$types";
import { requestPasswordReset } from "#lib/server/features/accounts/recovery.ts";
import { act } from "#lib/server/http/forms.ts";

export const actions = {
  /** The same answer for every valid address (no account enumeration); the mail goes out from the worker. */
  async default({ request }) {
    return act(request, async (fields) => ({ notice: await requestPasswordReset(fields) }));
  },
} satisfies Actions;
