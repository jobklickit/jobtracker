import type { Actions, PageServerLoadEvent } from "./$types";
import { error } from "@sveltejs/kit";
import {
  aiConfiguration,
  deleteRoute,
  saveRoute,
  saveSharedModel,
  testSharedModel,
  testRoute,
} from "#lib/server/features/admin/ai.ts";
import { isSuperuser } from "#lib/server/features/admin/staff.ts";
import { act, failed } from "#lib/server/http/forms.ts";
import type { Flash } from "#lib/server/http/flash.ts";
import { adminCtx, done } from "../staff.ts";

export async function load({ locals }: PageServerLoadEvent) {
  const ctx = adminCtx(locals.user);
  // Superusers only; to other staff the page does not exist.
  if (!(await isSuperuser(ctx))) error(404, "Nicht gefunden");
  return { ai: await aiConfiguration(ctx) };
}

type Event = { request: Request; locals: App.Locals; cookies: import("@sveltejs/kit").Cookies; url: URL };

/** Runs an admin command; a validation error comes back without the entered key (write-only). */
async function run(
  event: Event,
  command: (ctx: ReturnType<typeof adminCtx>, fields: unknown) => Promise<{ notices: Flash[] }>,
) {
  const result = await act(event.request, async (fields) =>
    done(event.cookies, event.url, (await command(adminCtx(event.locals.user), fields)).notices),
  );
  if (failed(result)) delete result.data.values.api_key;
  return result;
}

export const actions = {
  shared: (event) => run(event, saveSharedModel),
  test: async (event) => {
    const result = await act(event.request, async (fields) => {
      const ctx = adminCtx(event.locals.user);
      const notice = fields.op === "shared" ? await testSharedModel(ctx, fields) : await testRoute(ctx, fields);
      return { op: "test", notice };
    });
    if (failed(result)) delete result.data.values.api_key;
    return result;
  },
  route: (event) => run(event, saveRoute),
  deleteRoute: (event) => run(event, deleteRoute),
} satisfies Actions;
