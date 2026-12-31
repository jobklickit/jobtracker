// The Gespräch tab's writes: each posts to an action of /jobs/<id>/interview,
// one after another in the order they were made, and the page's load runs again after a success (an autosaved answer
// or reflection keeps the page as it is). A failure is a notification in the toast corner with "Aktualisieren",
// unless the caller shows it itself (an open sheet).
import { invalidateAll } from "$app/navigation";
import { toast } from "../../ui/toast.svelte.ts";
import { postAction, problem, type FieldValue } from "../notes/submit.ts";

export const NOT_SAVED = "Nicht gespeichert. Bitte erneut versuchen.";
export const NOT_REFRESHED = "Die Gesprächsvorbereitung konnte nicht aktualisiert werden.";

export type InterviewAction =
  | "itemCreate"
  | "itemState"
  | "itemDelete"
  | "answer"
  | "prepare"
  | "roundCreate"
  | "roundSave"
  | "roundDelete"
  | "thanks"
  | "note";

export type Outcome = { ok: true; data: Record<string, unknown> } | { ok: false; error: string };

/** "Aktualisieren" on a failure toast: the page's load once more. */
export function refresh(): void {
  invalidateAll().catch(() => toast(NOT_REFRESHED, "error"));
}

/** A failure as a notification with "Aktualisieren". */
export function notifyFailure(text: string): void {
  toast(text, "error", { label: "Aktualisieren", run: refresh });
}

export class InterviewWriter {
  /** A write is waiting or running. */
  pending = $state(false);
  #queue: Promise<unknown> = Promise.resolve();
  #queued = 0;

  constructor(private readonly jobId: () => number) {}

  /** The URL of an action; also a plain form's `action`. */
  url(action: InterviewAction | "notes-edit" | "notes-delete"): string {
    if (action === "notes-edit") return `/jobs/${this.jobId()}/notes?/edit`;
    if (action === "notes-delete") return `/jobs/${this.jobId()}/notes?/delete`;
    return `/jobs/${this.jobId()}/interview?/${action}`;
  }

  /**
   * Runs a write after the ones before it. `refresh: false` for autosaves; `quiet` when the caller shows the error
   * itself (no toast).
   */
  run(
    action: InterviewAction | "notes-edit" | "notes-delete",
    fields: Record<string, FieldValue> = {},
    { refresh = true, quiet = false }: { refresh?: boolean; quiet?: boolean } = {},
  ): Promise<Outcome> {
    this.#queued += 1;
    this.pending = true;
    const result = this.#queue.then(async (): Promise<Outcome> => {
      try {
        const answer = await postAction(this.url(action), fields, { refresh });
        if (answer.type === "success") return { ok: true, data: answer.data ?? {} };
        const error = problem(answer, NOT_SAVED);
        if (!quiet && answer.type !== "redirect") notifyFailure(error);
        return { ok: false, error };
      } finally {
        this.#queued -= 1;
        this.pending = this.#queued > 0;
      }
    });
    this.#queue = result;
    return result;
  }
}
