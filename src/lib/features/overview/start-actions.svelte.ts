// Start's card writes: one at a time for all three cards, each a form action of
// /start (or, for "Auf morgen", of the task's job), then Start's load runs again and the toast confirms. A refused
// or lost write answers false with its message, also kept in `error` for the cards' common status line.
import { toast } from "../../ui/toast.svelte.ts";
import { postAction, problem, type FieldValue } from "../notes/submit.ts";

const FAILED = "Änderung konnte nicht gespeichert werden.";

export class StartActions {
  pending = $state(false);
  error = $state("");

  /** Posts `fields` to `action` ("weeklyGoal", or a full URL); `notice` is the toast after a success. */
  async run(
    action: string,
    fields: Record<string, FieldValue | FieldValue[]>,
    notice: string,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    if (this.pending) return { ok: false, message: "" };
    this.pending = true;
    this.error = "";
    try {
      const url = action.startsWith("/") ? action : `/start?/${action}`;
      // A list (ids) goes as one comma-separated field.
      const flat = Object.fromEntries(
        Object.entries(fields).map(([name, value]) => [name, Array.isArray(value) ? value.join(",") : value]),
      );
      const result = await postAction(url, flat);
      if (result.type !== "success") {
        this.error = problem(result, FAILED);
        return { ok: false, message: this.error };
      }
      toast(notice);
      return { ok: true };
    } finally {
      this.pending = false;
    }
  }
}
