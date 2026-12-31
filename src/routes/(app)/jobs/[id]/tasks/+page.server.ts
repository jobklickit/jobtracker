// The job page's Aufgaben card and its "Als Nächstes" write here;
// the page itself is /jobs/<id>, whose load reads both with `jobPlanner`. Start's
// "Auf morgen" moves a task with `reschedule` too. With JavaScript an action answers its result and the page's load
// runs again; a plain form post comes back to the page (`from=start`: Start) with the notice or error as a toast.
import type { Actions, PageServerLoadEvent } from "./$types";
import { error, redirect, type RequestEvent } from "@sveltejs/kit";
import {
  createTask,
  deleteTask,
  editTask,
  rescheduleTask,
  setTaskDone,
  TASK_SAVED,
} from "#lib/server/features/planner/tasks.ts";
import { addFlash } from "#lib/server/http/flash.ts";
import { act, failed } from "#lib/server/http/forms.ts";
import { signedIn } from "#lib/server/http/signed-in.ts";
import type { Ctx } from "#lib/server/context.ts";

type Fields = Record<string, string | string[]>;

function jobId(params: { id: string }): number {
  if (!/^\d{1,18}$/.test(params.id)) error(404, "Nicht gefunden");
  return Number(params.id);
}

/** Nothing to show here: the tasks are on the job page. */
export function load({ params }: PageServerLoadEvent) {
  redirect(303, `/jobs/${jobId(params)}#aufgaben`);
}

/** Runs the command; a plain form post goes back with a toast instead of an action result. */
function action<T extends { notice: string }>(
  op: string,
  command: (ctx: Ctx, id: number, fields: Fields) => Promise<T>,
) {
  return async (event: RequestEvent<{ id: string }>) => {
    const id = jobId(event.params);
    const result = await act(event.request, async (fields) => ({
      op,
      ...(await command(signedIn(event), id, fields)),
    }));
    if (event.request.headers.get("x-sveltekit-action") === "true") return result;
    if (failed(result)) {
      const messages = Object.values(result.data.errors).flat();
      addFlash(event.cookies, messages.join(" ") || "Nicht gespeichert. Bitte erneut versuchen.", "error");
    } else addFlash(event.cookies, result.notice);
    const start = event.url.searchParams.get("from") === "start";
    redirect(303, start ? "/" : `/jobs/${id}#${op === "step" ? "actions" : "aufgaben"}`);
  };
}

export const actions = {
  create: action("create", async (ctx, id, fields) => ({ notice: TASK_SAVED, ...(await createTask(ctx, id, fields)) })),
  edit: action("edit", async (ctx, id, fields) => {
    await editTask(ctx, id, fields);
    return { notice: TASK_SAVED };
  }),
  complete: action("complete", async (ctx, id, fields) => ({
    notice: TASK_SAVED,
    ...(await setTaskDone(ctx, id, fields)),
  })),
  delete: action("delete", async (ctx, id, fields) => {
    await deleteTask(ctx, id, fields);
    return { notice: TASK_SAVED };
  }),
  // "Als Nächstes": "Erledigt".
  step: action("step", async (ctx, id, fields) => {
    const { completed } = await setTaskDone(ctx, id, fields);
    return { notice: completed ? "Schritt erledigt" : "Schritt wieder geöffnet", completed };
  }),
  // Start's "Auf morgen".
  reschedule: action("reschedule", async (ctx, id, fields) => {
    await rescheduleTask(ctx, id, fields);
    return { notice: "Schritt verschoben" };
  }),
} satisfies Actions;
