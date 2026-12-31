// Component tests of the job page: stands in for the page's form actions. `$app/forms` (enhance, deserialize) and
// `$app/navigation` are mocked with these, and `fetch` posts here, so a test sees every request and decides each
// answer. Used as: vi.mock("$app/forms", async () => (await import("./fake-actions.ts")).forms).
import { flushSync } from "svelte";
import { find } from "../../ui/test/render.ts";
import type { JobPage } from "../../server/features/jobs/page.ts";

export interface Sent {
  action: string;
  fields: Record<string, string>;
}

/** What an action answers (SvelteKit's ActionResult, written loosely enough for literals in tests). */
export type FakeResult =
  | { type: "success"; status: number; data?: Record<string, unknown> }
  | { type: "failure"; status: number; data?: Record<string, unknown> }
  | { type: "redirect"; status: number; location: string }
  | { type: "error"; status?: number; error: unknown };

type Answer = FakeResult | Promise<FakeResult>;

export const server = {
  requests: [] as Sent[],
  /** Answers a request; the default is success with notice "Gespeichert". */
  respond: (_sent: Sent): Answer => ({ type: "success", status: 200, data: { notice: "Gespeichert" } }),
  /** How often the page data was reloaded. */
  invalidations: 0,
  reset() {
    this.requests = [];
    this.invalidations = 0;
    this.respond = () => ({ type: "success", status: 200, data: { notice: "Gespeichert" } });
  },
};

const fieldsOf = (data: FormData) =>
  Object.fromEntries([...data].filter((entry): entry is [string, string] => typeof entry[1] === "string"));

async function answer(sent: Sent): Promise<FakeResult> {
  server.requests.push(sent);
  return server.respond(sent);
}

/** `fetch` for JobForm.send: `?/<action>` with a FormData body. */
export async function fakeFetch(url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const action = String(url).split("?/")[1] ?? "";
  const result = await answer({ action, fields: fieldsOf(init?.body as FormData) });
  return new Response(JSON.stringify(result));
}

type Submit = (input: {
  formData: FormData;
  formElement: HTMLFormElement;
  action: URL;
  submitter: HTMLElement | null;
  controller: AbortController;
  cancel: () => void;
}) => unknown;

export const forms = {
  deserialize: (text: string) => JSON.parse(text) as FakeResult,
  /** use:enhance: submits run the submit function, then the fake server, then its callback. */
  enhance(form: HTMLFormElement, submit: Submit = () => {}) {
    const listener = async (event: SubmitEvent) => {
      event.preventDefault();
      const formData = new FormData(form);
      const action = new URL(form.getAttribute("action") ?? "", "http://localhost/jobs/42");
      let cancelled = false;
      const after = await submit({
        formData,
        formElement: form,
        action,
        submitter: event.submitter as HTMLElement | null,
        controller: new AbortController(),
        cancel: () => (cancelled = true),
      });
      if (cancelled) return;
      const result = await answer({ action: action.search.replace(/^\?\//, ""), fields: fieldsOf(formData) });
      const update = async () => {
        if (result.type === "success") server.invalidations += 1;
      };
      if (typeof after === "function") await after({ result, update, formData, formElement: form, action });
    };
    form.addEventListener("submit", listener);
    return { destroy: () => form.removeEventListener("submit", listener) };
  },
};

export const navigation = {
  invalidateAll: async () => {
    server.invalidations += 1;
  },
  invalidate: async () => {
    server.invalidations += 1;
  },
  goto: async () => {},
};

/** Lets pending promises and Svelte's updates run. */
export async function settle(rounds = 5) {
  for (let i = 0; i < rounds; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** A request the test answers later. */
export function deferred() {
  let resolve!: (result: FakeResult) => void;
  const promise = new Promise<FakeResult>((done) => (resolve = done));
  return { promise, resolve };
}

/** A job page as the load returns it: a new, open job with nothing fetched yet. */
export function jobFixture(overrides: Partial<JobPage> = {}): JobPage {
  return {
    id: 42,
    title: "Engineer",
    company: "Acme",
    location: "Berlin",
    url: "https://example.com/role",
    host: "example.com",
    status: "NEW",
    archived: false,
    closed: false,
    step: 0,
    reached: 0,
    progress: [
      { status: "NEW", date: "2026-10-01" },
      { status: "APPLIED", date: null },
      { status: "INTERVIEW", date: null },
      { status: "OFFER", date: null },
    ],
    closedDate: null,
    withdrawn: false,
    offerAcceptedDate: null,
    applicationDate: null,
    workMode: "",
    tags: ["Favorit"],
    knownTags: [],
    interest: null,
    listingUnavailable: false,
    processing: false,
    import: null,
    listing: null,
    snapshots: [],
    contacts: [],
    position: null,
    place: "Acme, Berlin",
    placeLookedUp: false,
    home: { address: "", city: "", lat: null, lon: null },
    preferredMode: "",
    commute: { minutes: null, mode: "car", checkedAt: null, current: false, estimate: "off" },
    digest: {
      role: "",
      state: "missing",
      error: "",
      hasDescription: false,
      canGenerate: false,
      queued: false,
      auto: false,
    },
    companyBrief: {
      about: "",
      facts: [],
      contact: null,
      error: "",
      hasDescription: false,
      canGenerate: false,
      queued: false,
      auto: false,
    },
    ...overrides,
  };
}

/** Types into a field the way the browser reports it. */
export function input(selector: string, value: string) {
  const field = find<HTMLInputElement>(selector);
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.dispatchEvent(new Event("change", { bubbles: true }));
  flushSync();
}

export function submit(selector: string | HTMLElement) {
  const form = typeof selector === "string" ? find(selector) : selector;
  form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
  flushSync();
}

/** Clicks a submit button the way a browser does: the form submits with it as submitter. */
export function press(button: HTMLButtonElement) {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  button.dispatchEvent(event);
  if (!event.defaultPrevented && button.type === "submit" && !button.disabled)
    button.form?.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: button }));
  flushSync();
}
