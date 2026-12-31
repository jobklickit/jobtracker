// The job page's writes: every save is a form action of the page (`?/status`, `?/details`, …). Buttons sit in real
// forms enhanced with `submit`; the edit sheets (which need JavaScript anyway) post with `send`. Both share one
// pending flag per form, so a second click while saving does nothing, show the action's
// notice as a toast, keep the field errors, and let the page's load bring the new data (brief rule 6).
import { deserialize, type ActionResult, type SubmitFunction } from "$app/forms";
import { goto, invalidateAll } from "$app/navigation";
import { startRequest } from "../../ui/progress.svelte.ts";
import { toast } from "../../ui/toast.svelte.ts";

export type FieldErrors = Record<string, string[]>;

export const NOT_SAVED = "Nicht gespeichert. Bitte erneut versuchen.";

export class JobForm {
  pending = $state(false);
  errors = $state<FieldErrors>({});

  /** Every message for fields not in `shown`, as one line (the sheet's or card's error line). */
  rest(shown: readonly string[] = []): string {
    return Object.entries(this.errors)
      .filter(([name]) => !shown.includes(name))
      .flatMap(([, messages]) => messages)
      .join(" ");
  }

  reset() {
    this.errors = {};
  }

  #apply(result: ActionResult): boolean {
    if (result.type === "success" || result.type === "redirect") {
      const notice = result.type === "success" ? result.data?.notice : "";
      if (typeof notice === "string" && notice) toast(notice);
      return true;
    }
    if (result.type === "failure") {
      const errors = (result.data as { errors?: FieldErrors } | undefined)?.errors;
      this.errors = errors && Object.keys(errors).length ? errors : { __all__: [NOT_SAVED] };
    } else this.errors = { __all__: [NOT_SAVED] };
    return false;
  }

  /** For `use:enhance` on a form whose action is one of the page's. */
  submit: SubmitFunction = ({ cancel }) => {
    if (this.pending) {
      cancel();
      return;
    }
    this.pending = true;
    this.errors = {};
    const done = startRequest();
    return async ({ result, update }) => {
      try {
        if (this.#apply(result)) await update({ reset: false });
      } finally {
        this.pending = false;
        done();
      }
    };
  };

  /** Posts `fields` to the page's action `?/<action>`; true once saved and the page data is fresh. */
  async send(action: string, fields: Record<string, string> = {}): Promise<boolean> {
    if (this.pending) return false;
    this.pending = true;
    this.errors = {};
    const done = startRequest();
    try {
      const body = new FormData();
      for (const [name, value] of Object.entries(fields)) body.append(name, value);
      const response = await fetch(`?/${action}`, {
        method: "POST",
        body,
        headers: { accept: "application/json", "x-sveltekit-action": "true" },
      });
      const result = deserialize(await response.text());
      if (!this.#apply(result)) return false;
      if (result.type === "redirect") await goto(result.location, { invalidateAll: true });
      else await invalidateAll();
      return true;
    } catch {
      this.errors = { __all__: [NOT_SAVED] };
      return false;
    } finally {
      this.pending = false;
      done();
    }
  }
}
