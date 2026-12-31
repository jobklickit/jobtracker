// Entdecken's writes from code, the way a plain form post reaches them without JavaScript: one page action per
// operation (src/routes/(app)/entdecken/+page.server.ts). After a successful write the page's load runs again, so
// the suggestions and agents arrive fresh as props. One write at a time; `key` says which one is busy.
import { postAction, type FieldValue } from "../notes/submit.ts";

export const ACTIONS = "/entdecken";
const FALLBACK = "Nicht gespeichert. Bitte erneut versuchen.";

type Key = string | number | null;
export type Fields = Record<string, unknown>;

/** A field as the form posts it: lists and objects as JSON (the actions parse them), the rest as text. */
function field(value: unknown): FieldValue {
  if (value === undefined || value === null) return value;
  return typeof value === "object" ? JSON.stringify(value) : (value as FieldValue);
}

export class FinderActions {
  pending = $state(false);
  key = $state<Key>(null);
  errors = $state<Record<string, string[]>>({});
  notice = $state("");
  /** Where the last write's messages belong: the finder, or the agents panel. */
  scope = $state<"finder" | "agents">("finder");
  error = $derived(Object.values(this.errors).flat().join(" "));

  /** Posts `fields` to the action `name`; its answer, or null when it was refused (the messages in `errors`). */
  async run<T = Record<string, unknown>>(
    name: string,
    fields: Fields = {},
    key: Key = name,
    scope: "finder" | "agents" = "finder",
  ): Promise<T | null> {
    if (this.pending) return null;
    this.pending = true;
    this.key = key;
    this.scope = scope;
    this.errors = {};
    this.notice = "";
    try {
      const body = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, field(v)]));
      const result = await postAction(`${ACTIONS}?/${name}`, body);
      if (result.type === "success") {
        const data = (result.data ?? {}) as T & { notice?: string };
        this.notice = data.notice ?? "";
        return data;
      }
      const errors =
        result.type === "failure"
          ? (result.data as { errors?: Record<string, string[]> } | undefined)?.errors
          : undefined;
      this.errors = errors && Object.keys(errors).length ? errors : { __all__: [FALLBACK] };
      return null;
    } finally {
      this.pending = false;
      this.key = null;
    }
  }

  clear() {
    this.errors = {};
    this.notice = "";
  }
}
