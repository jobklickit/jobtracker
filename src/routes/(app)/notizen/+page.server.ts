// Notizen: every note of the user, filed under a job or "ohne Zuordnung". One load, one action
// per operation; each runs one command. A validation error comes back as `{errors, values}`.
import type { Actions, PageServerLoadEvent } from "./$types";
import { addNote, deleteNote, editNote } from "#lib/server/features/notes/commands.ts";
import { notesPage } from "#lib/server/features/notes/queries.ts";
import { act } from "#lib/server/http/forms.ts";
import { signedIn, signedInLoad } from "#lib/server/http/signed-in.ts";
import { pageContent } from "#lib/server/http/page-content.ts";

export async function load(event: PageServerLoadEvent) {
  return pageContent(event, notesPage(signedInLoad(event)));
}

export const actions = {
  add: async (event) =>
    act(event.request, async (fields) => {
      const { note, replayed } = await addNote(signedIn(event), fields);
      return { op: "add", notice: "Notiz gespeichert.", note, replayed };
    }),

  edit: async (event) =>
    act(event.request, async (fields) => ({ op: "edit", note: await editNote(signedIn(event), fields) })),

  delete: async (event) =>
    act(event.request, async (fields) => ({
      op: "delete",
      notice: "Notiz gelöscht.",
      ...(await deleteNote(signedIn(event), fields)),
    })),
} satisfies Actions;
