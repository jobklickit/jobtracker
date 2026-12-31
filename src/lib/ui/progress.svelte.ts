// Requests the page waits for (autosave, uploads, AI calls through the fetch helper) drive the 3px progress bar at the
// top of the page (ProgressBar), together with SvelteKit's own navigations. Mark a request busy while it runs:
//
//   const done = startRequest();
//   try { await fetch(…) } finally { done(); }
//
// or `await trackRequest(fetch(…))`.

class RequestCounter {
  pending = $state(0);
}

/** The number of requests under way. */
export const requests = new RequestCounter();

/** Marks one request as under way; call the returned function once it has ended (a second call does nothing). */
export function startRequest(): () => void {
  if (typeof window === "undefined") return () => {};
  requests.pending += 1;
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    requests.pending = Math.max(0, requests.pending - 1);
  };
}

/** Shows the progress bar while `work` runs. */
export async function trackRequest<T>(work: Promise<T>): Promise<T> {
  const done = startRequest();
  try {
    return await work;
  } finally {
    done();
  }
}
