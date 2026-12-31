// The settings page's forms as form actions with enhance: the button
// shows "Wird gespeichert …", a notice goes to the toast corner, a successful save clears the fields (passwords, the
// token name), `beforeunload` warns while a save runs. Errors come from the page's `form`, matched by the hidden
// field `op` each form carries.
import { tick } from "svelte";
import type { ActionResult, SubmitFunction } from "$app/forms";
import { toast } from "../../ui/toast.svelte.ts";

type FieldErrors = Record<string, string[]>;

/** What an action answered: `{op, notice, …}` on success, `{errors, values: {op, …}}` on a validation error. */
export type SettingsResult =
  | { op?: string; notice?: string; errors?: FieldErrors; values?: Record<string, string>; [key: string]: unknown }
  | null
  | undefined;

/** The messages of the form `op` from the page's last action result. */
export function errorsFor(result: SettingsResult, op: string): FieldErrors {
  return result?.values?.op === op ? (result.errors ?? {}) : {};
}

export class SettingsForm {
  pending = $state(false);

  constructor(
    private readonly options: {
      /** Ask before sending (window.confirm). */
      confirm?: string;
      /** Switches that save on change: no pending guard, so a change during a save is sent too. */
      autosave?: boolean;
      /** Runs with every result, before the page data is refreshed. */
      onresult?: (result: ActionResult) => void;
    } = {},
  ) {}

  submit: SubmitFunction = ({ cancel }) => {
    const { confirm, autosave, onresult } = this.options;
    if ((!autosave && this.pending) || (confirm && !window.confirm(confirm))) {
      cancel();
      return;
    }
    this.pending = true;
    return async ({ result, update }) => {
      this.pending = false;
      if (result.type === "success" && typeof result.data?.notice === "string") toast(result.data.notice);
      onresult?.(result);
      const tested = result.type === "success" && result.data?.op === "test";
      await update({ reset: !autosave && !tested, invalidateAll: !tested });
    };
  };
}

/** "Kopieren": to the clipboard; where that fails the text is selected for the user to copy. */
export async function copyText(value: string, input: HTMLInputElement | null | undefined, reveal?: () => void) {
  try {
    await navigator.clipboard.writeText(value);
    toast("Kopiert");
  } catch {
    reveal?.();
    await tick();
    input?.focus();
    input?.select();
    toast("Bitte den markierten Text kopieren.");
  }
}
