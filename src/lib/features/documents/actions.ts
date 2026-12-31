// The documents' writes from the browser: each is a form action of /jobs/<id>/documents (`?/save`, `?/create`, …),
// posted the way `use:enhance` does. Unlike notes/submit.ts this does not reload the page by itself: the editor
// decides (an autosave answers the saved document; a command reloads; a follow-up draft on Start needs no reload).
import { deserialize, type ActionResult } from "$app/forms";
import { startRequest } from "../../ui/progress.svelte.ts";
import { FILE_STEMS } from "../../copy/documents.ts";

export type Fields = Record<string, string>;

/** Posts `fields` to the documents action `op` of job `jobId`; a lost connection is an error result. */
export async function documentAction(jobId: number, op: string, fields: Fields = {}): Promise<ActionResult> {
  const done = startRequest();
  try {
    const response = await fetch(`/jobs/${jobId}/documents?/${op}`, {
      method: "POST",
      body: new URLSearchParams(fields),
      headers: { accept: "application/json", "x-sveltekit-action": "true" },
    });
    return deserialize(await response.text());
  } catch {
    return { type: "error", error: { status: 0, message: "Keine Verbindung" } };
  } finally {
    done();
  }
}

/** The messages of a refused action, joined; `fallback` for anything else (lost connection, server error). */
export function refusal(result: ActionResult, fallback: string): string {
  if (result.type !== "failure") return fallback;
  const errors = (result.data as { errors?: Record<string, string[]> } | undefined)?.errors ?? {};
  return Object.values(errors).flat().join(" ") || fallback;
}

/** "Anschreiben Acme.pdf": the name a download is saved under. */
export function fileName(kind: string, company: string, format: "pdf" | "docx"): string {
  return `${FILE_STEMS[kind] ?? "Dokument"} ${company || "Bewerbung"}.${format}`;
}

/** Fetches a document's PDF or Word file and saves it under `name`; false when the server could not make it. */
export async function saveFile(url: string, name: string): Promise<boolean> {
  const done = startRequest();
  try {
    const response = await fetch(url, { credentials: "same-origin", cache: "no-store" });
    if (!response.ok) return false;
    const href = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = href;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
    return true;
  } catch {
    return false;
  } finally {
    done();
  }
}
