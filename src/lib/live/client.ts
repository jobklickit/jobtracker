// The browser's side of live updates: one event stream per tab, started by the app shell. Each
// event re-runs the loads that depend on its topic; loads that depend on none stay as they are. After the stream
// reconnects (or the server says events were missed) everything is re-read once, to catch up.
import { invalidate, invalidateAll } from "$app/navigation";
import { dependenciesOf, parseLiveEvent } from "./topics.ts";

export const EVENTS_URL = "/events";
/** Waits before reopening a stream the server refused (signed out, a deploy's 502); doubled up to the maximum. */
export const REOPEN_MIN_MS = 2_000;
export const REOPEN_MAX_MS = 60_000;

const quietly = (promise: Promise<unknown>) => void promise.catch(() => {});

/** Opens the stream. Returns the function that closes it for good. */
export function startLive(url = EVENTS_URL): () => void {
  let source: EventSource | undefined;
  let reopen: ReturnType<typeof setTimeout> | undefined;
  let delay = REOPEN_MIN_MS;
  let connectedBefore = false;
  // Events arriving together (fetch done, then parse done) re-run each load once.
  const pending = new Set<string>();
  const flush = () => {
    for (const dependency of pending) quietly(invalidate(dependency));
    pending.clear();
  };

  function open() {
    reopen = undefined;
    const current = new EventSource(url);
    source = current;
    current.onopen = () => {
      delay = REOPEN_MIN_MS;
      if (connectedBefore) quietly(invalidateAll());
      connectedBefore = true;
    };
    current.onmessage = (message: MessageEvent<string>) => {
      const event = parseLiveEvent(message.data);
      if (!event) return;
      if (!pending.size) queueMicrotask(flush);
      for (const dependency of dependenciesOf(event)) pending.add(dependency);
    };
    current.addEventListener("sync", () => quietly(invalidateAll()));
    current.onerror = () => {
      // A dropped stream is reopened by the browser itself (then `onopen` catches up); a refused one stays closed.
      if (current.readyState !== EventSource.CLOSED || source !== current) return;
      source = undefined;
      reopen = setTimeout(open, delay);
      delay = Math.min(delay * 2, REOPEN_MAX_MS);
    };
  }

  open();
  return () => {
    clearTimeout(reopen);
    reopen = undefined;
    const current = source;
    source = undefined;
    current?.close();
  };
}
