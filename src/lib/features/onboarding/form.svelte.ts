// The setup's forms: each step is a real form posting to one of the page's actions. A saved step redirects (its
// notice comes back as a flash toast); an inline save answers `{saved, notice}`; a refused one answers the messages.
// One pending flag per form, so a second click while saving does nothing.
import type { ActionResult, SubmitFunction } from "$app/forms";
import { invalidateAll } from "$app/navigation";
import { startRequest } from "../../ui/progress.svelte.ts";
import { toast } from "../../ui/toast.svelte.ts";

export type FieldErrors = Record<string, string[]>;

export const NOT_SAVED = "Nicht gespeichert. Bitte erneut versuchen.";
export const DISCARD = "Ungespeicherte Änderungen verwerfen?";

export class StepForm {
  pending = $state(false);
  errors = $state<FieldErrors>({});
  /** The user changed a field since the page loaded or the last save. */
  dirty = $state(false);

  constructor(private readonly options: { confirm?: (submitter: HTMLElement | null) => string } = {}) {}

  /** Every message, for the step's status lines. */
  get messages(): string[] {
    return Object.values(this.errors).flat();
  }

  #apply(result: ActionResult): boolean {
    if (result.type === "success" || result.type === "redirect") {
      const notice = result.type === "success" ? result.data?.notice : "";
      if (typeof notice === "string" && notice) toast(notice);
      this.dirty = false;
      return true;
    }
    if (result.type === "failure") {
      const errors = (result.data as { errors?: FieldErrors } | undefined)?.errors;
      this.errors = errors && Object.keys(errors).length ? errors : { __all__: [NOT_SAVED] };
    } else this.errors = { __all__: [NOT_SAVED] };
    return false;
  }

  /** For `use:enhance`. A refused save reloads the page's data (a newer review version) and keeps the inputs. */
  submit: SubmitFunction = ({ cancel, submitter }) => {
    const question = this.options.confirm?.(submitter);
    if (this.pending || (question && !window.confirm(question))) {
      cancel();
      return;
    }
    this.pending = true;
    this.errors = {};
    const done = startRequest();
    return async ({ result, update }) => {
      try {
        // The page moves on: nothing to warn about any more.
        if (result.type === "redirect") this.dirty = false;
        if (this.#apply(result)) await update({ reset: false });
        else await invalidateAll().catch(() => {});
      } finally {
        this.pending = false;
        done();
      }
    };
  };
}
