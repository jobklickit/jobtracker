import type { Actions, PageServerLoadEvent } from "./$types";
import { changeAiAllowance, setUsersActive } from "#lib/server/features/admin/commands.ts";
import { listUsers } from "#lib/server/features/admin/queries.ts";
import { isSuperuser } from "#lib/server/features/admin/staff.ts";
import { act } from "#lib/server/http/forms.ts";
import { adminCtx, done } from "../staff.ts";

export async function load({ locals, url }: PageServerLoadEvent) {
  const ctx = adminCtx(locals.user);
  return {
    users: await listUsers(ctx, Object.fromEntries(url.searchParams)),
    canManageAi: await isSuperuser(ctx),
  };
}

export const actions = {
  active: ({ request, locals, cookies, url }) =>
    act(request, async (fields) => done(cookies, url, (await setUsersActive(adminCtx(locals.user), fields)).notices)),
  ai: ({ request, locals, cookies, url }) =>
    act(request, async (fields) =>
      done(cookies, url, (await changeAiAllowance(adminCtx(locals.user), fields)).notices),
    ),
} satisfies Actions;
