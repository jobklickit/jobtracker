// Posting to a note action from code (the edit sheets, the pin toggles, the composers), the way `use:enhance` does:
// the same form action a plain form post reaches without JavaScript. After a successful write the page's load runs
// again (brief rule 6), so the notes arrive fresh as props; a redirect (signed out meanwhile) is followed.
import { deserialize, type ActionResult } from "$app/forms";
import { goto, invalidateAll } from "$app/navigation";

export type FieldValue = string | number | boolean | null | undefined;

/** What a note action answered; a lost connection is an error result. `refresh: false` (an autosave that changes
 *  nothing else on the page) keeps the page's data as it is. */
export async function postAction(
  action: string,
  fields: Record<string, FieldValue>,
  { refresh = true }: { refresh?: boolean } = {},
): Promise<ActionResult> {
  const body = new URLSearchParams();
  for (const [name, value] of Object.entries(fields))
    if (value !== undefined) body.set(name, value === null ? "" : String(value));
  let result: ActionResult;
  try {
    const response = await fetch(action, {
      method: "POST",
      body,
      headers: { accept: "application/json", "x-sveltekit-action": "true" },
    });
    result = deserialize(await response.text());
  } catch {
    return { type: "error", error: { status: 0, message: "Keine Verbindung" } };
  }
  if (result.type === "success") {
    if (refresh) await invalidateAll();
  } else if (result.type === "redirect") await goto(result.location, { invalidateAll: true });
  return result;
}

/** The messages of a refused write, joined; `fallback` for anything else (lost connection, server error). */
export function problem(result: ActionResult, fallback: string): string {
  if (result.type !== "failure") return fallback;
  const errors = (result.data as { errors?: Record<string, string[]> } | undefined)?.errors ?? {};
  return Object.values(errors).flat().join(" ") || fallback;
}
