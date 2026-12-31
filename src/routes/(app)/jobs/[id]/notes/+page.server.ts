// The job page's Notizen card writes here; the page itself is
// /jobs/<id>, whose load lists the notes with `jobNotes`. With JavaScript (JobNotes.svelte) an action answers its
// result and the job page refreshes its load. A plain form post (no JavaScript) shows the notice or the error as a
// toast on the job page it returns to.
import type { Actions, PageServerLoadEvent } from "./$types";
import { error, redirect, type RequestEvent } from "@sveltejs/kit";
import { addNote, deleteNote, editNote } from "#lib/server/features/notes/commands.ts";
import { addFlash } from "#lib/server/http/flash.ts";
import { act, failed } from "#lib/server/http/forms.ts";
import { signedIn } from "#lib/server/http/signed-in.ts";

function jobId(params: { id: string }): number {
  if (!/^\d{1,18}$/.test(params.id)) error(404, "Nicht gefunden");
  return Number(params.id);
}

/** Nothing to show here: the notes are on the job page. */
export function load({ params }: PageServerLoadEvent) {
  redirect(303, `/jobs/${jobId(params)}#notizen`);
}

/** Runs the command; a plain form post goes back to the job page with a toast instead of an action result. */
async function run<T extends { op: string; notice?: string }>(
  event: RequestEvent<{ id: string }>,
  command: (fields: Record<string, string | string[]>, id: number) => Promise<T>,
) {
  const id = jobId(event.params);
  const result = await act(event.request, (fields) => command(fields, id));
  if (event.request.headers.get("x-sveltekit-action") === "true") return result;
  if (failed(result)) {
    const messages = Object.values(result.data.errors).flat();
    addFlash(event.cookies, messages.join(" ") || "Nicht gespeichert. Bitte erneut versuchen.", "error");
  } else if (result.notice) addFlash(event.cookies, result.notice);
  redirect(303, `/jobs/${id}#notizen`);
}

export const actions = {
  add: async (event) =>
    run(event, async (fields, id) => {
      // The job comes from the address; the card has no title.
      const { note, replayed } = await addNote(signedIn(event), { ...fields, job: String(id), title: "" });
      return { op: "add", id: note.id, replayed };
    }),

  edit: async (event) =>
    run(event, async (fields, id) => {
      const note = await editNote(signedIn(event), fields, { jobId: id });
      return { op: "edit", notice: "Gespeichert", id: note?.id ?? null };
    }),

  delete: async (event) =>
    run(event, async (fields, id) => ({
      op: "delete",
      notice: "Notiz gelöscht",
      ...(await deleteNote(signedIn(event), fields, { jobId: id })),
    })),
} satisfies Actions;
