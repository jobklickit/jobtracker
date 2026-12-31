// Test helper for the notes components (not used by the app): a stand-in for the form actions behind `postAction`.
// It records every post (action name, fields), answers with what the test's `respond` returns, and on success runs
// `refresh` in place of the page's load, like `invalidateAll` would. `$app/forms` and `$app/navigation` are mocked
// in the tests to route through here.
import { flushSync } from "svelte";

export interface Posted {
  url: string;
  action: string;
  fields: Record<string, string>;
}

export type Answer =
  | { type: "success"; data?: Record<string, unknown> }
  | { type: "failure"; status?: number; data: { errors: Record<string, string[]> } }
  | { type: "error"; status?: number; error: { message: string } }
  | "network";

export class FakeActions {
  posted: Posted[] = [];
  respond: (post: Posted) => Answer | Promise<Answer> = () => ({ type: "success", data: {} });
  refresh: () => void = () => {};

  fetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const fields = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
    const post = { url, action: url.split("?/")[1] ?? "", fields };
    this.posted.push(post);
    const answer = await this.respond(post);
    if (answer === "network") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify({ status: 200, ...answer }));
  };
}

/** Waits until `check` holds, flushing Svelte's updates in between. */
export async function until(check: () => unknown, ms = 1000): Promise<void> {
  const start = Date.now();
  for (;;) {
    flushSync();
    if (check()) return;
    if (Date.now() - start > ms) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Types into a field: sets the value and fires `input`. */
export function type(field: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
}

export function submit(form: HTMLFormElement): void {
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  flushSync();
}

/** Fires `beforeunload` and tells whether the page asked to stay. */
export function leaving(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}
