// The profile page's writes from code: each posts to one of the page's form actions (`?/details`, `?/skillsAdd`, …)
// the way `use:enhance` does, shows the action's notice as a toast, keeps the field errors, and lets the page's load
// bring the new data (brief rule 6). One pending flag per form: a second click while saving does nothing. Lists
// (the Suchwünsche' chosen terms) go as repeated fields.
import { deserialize, type ActionResult } from "$app/forms";
import { goto, invalidateAll } from "$app/navigation";
import { startRequest } from "../../ui/progress.svelte.ts";
import { toast } from "../../ui/toast.svelte.ts";

export type FieldErrors = Record<string, string[]>;
export type FieldValue = string | number | null | undefined | readonly string[] | Blob;

export const NOT_SAVED = "Nicht gespeichert. Bitte erneut versuchen.";

export class ProfileForm {
  pending = $state(false);
  errors = $state<FieldErrors>({});

  /** Every message for fields not in `shown`, as one line. */
  rest(shown: readonly string[] = []): string {
    return Object.entries(this.errors)
      .filter(([name]) => !shown.includes(name))
      .flatMap(([, messages]) => messages)
      .join(" ");
  }

  reset() {
    this.errors = {};
  }

  /** Posts `fields` to the page's action `?/<action>`; true once saved and the page data is fresh. */
  async send(action: string, fields: Record<string, FieldValue> = {}): Promise<boolean> {
    if (this.pending) return false;
    this.pending = true;
    this.errors = {};
    const done = startRequest();
    try {
      const body = new FormData();
      for (const [name, value] of Object.entries(fields)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) for (const item of value) body.append(name, item);
        else if (value instanceof Blob) body.append(name, value);
        else body.append(name, value === null ? "" : String(value));
      }
      const response = await fetch(`?/${action}`, {
        method: "POST",
        body,
        headers: { accept: "application/json", "x-sveltekit-action": "true" },
      });
      const result: ActionResult = deserialize(await response.text());
      if (result.type === "redirect") {
        await goto(result.location, { invalidateAll: true });
        return true;
      }
      if (result.type === "success") {
        const notice = result.data?.notice;
        if (typeof notice === "string" && notice) toast(notice);
        await invalidateAll();
        return true;
      }
      const errors = result.type === "failure" ? (result.data as { errors?: FieldErrors } | undefined)?.errors : null;
      this.errors = errors && Object.keys(errors).length ? errors : { __all__: [NOT_SAVED] };
      return false;
    } catch {
      this.errors = { __all__: [NOT_SAVED] };
      return false;
    } finally {
      this.pending = false;
      done();
    }
  }
}
