// Start's cards write here;
// the page itself is /, whose load reads the cards with `startCards`. With JavaScript an action answers its result
// and Start's load runs again; a plain form post comes back to Start with the notice or error as a toast.
import { redirect, type RequestEvent } from "@sveltejs/kit";
import {
  archiveJobs,
  markFollowedUp,
  restoreJobs,
  saveWeeklyGoal,
  tickTasks,
} from "#lib/server/features/planner/start.ts";
import { addFlash } from "#lib/server/http/flash.ts";
import { act, failed } from "#lib/server/http/forms.ts";
import { signedIn } from "#lib/server/http/signed-in.ts";
import type { Ctx } from "#lib/server/context.ts";

/** Nothing to show here: the cards are on Start. */
export function load() {
  redirect(303, "/");
}

/** Runs the command; a plain form post goes back to Start with a toast instead of an action result. */
function action(op: string, command: (ctx: Ctx, fields: Record<string, string | string[]>) => Promise<object>) {
  return async (event: RequestEvent) => {
    const result = await act(event.request, async (fields) => ({ op, ...(await command(signedIn(event), fields)) }));
    if (event.request.headers.get("x-sveltekit-action") === "true") return result;
    if (failed(result)) {
      const messages = Object.values(result.data.errors).flat();
      addFlash(event.cookies, messages.join(" ") || "Änderung konnte nicht gespeichert werden.", "error");
    } else if ("notice" in result && typeof result.notice === "string") addFlash(event.cookies, result.notice);
    redirect(303, "/");
  };
}

export const actions = {
  weeklyGoal: action("weeklyGoal", saveWeeklyGoal),
  tasks: action("tasks", tickTasks),
  followUp: action("followUp", markFollowedUp),
  archive: action("archive", archiveJobs),
  restore: action("restore", restoreJobs),
};
