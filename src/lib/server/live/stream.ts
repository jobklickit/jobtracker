// One server-sent-event stream per signed-in tab: the user's live events as `message`s, `sync` when events may have
// been missed, and a comment line every 25 s so proxies keep the idle connection open. Closing the tab cancels the
// body (or aborts the request); both end the subscription and the heartbeat.
import { subscribe, type LiveMessage } from "./hub.ts";

export const HEARTBEAT_MS = 25_000;
/** How long the browser waits before reconnecting a dropped stream. */
export const RETRY_MS = 3_000;

export const STREAM_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-transform",
  connection: "keep-alive",
  // nginx: pass every event on at once instead of buffering the response.
  "x-accel-buffering": "no",
};

function format(message: Exclude<LiveMessage, { kind: "close" }>): string {
  return message.kind === "sync" ? "event: sync\ndata: {}\n\n" : `data: ${JSON.stringify(message.event)}\n\n`;
}

export function eventStream(
  userId: number,
  { signal, heartbeatMs = HEARTBEAT_MS }: { signal?: AbortSignal; heartbeatMs?: number } = {},
): Response {
  const encoder = new TextEncoder();
  let end = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      const write = (text: string) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          end();
        }
      };
      const abort = () => {
        end();
        try {
          controller.close();
        } catch {
          // Already closed or cancelled.
        }
      };
      const unsubscribe = subscribe(userId, (message) => (message.kind === "close" ? abort() : write(format(message))));
      const heartbeat = setInterval(() => write(": ping\n\n"), heartbeatMs);
      end = () => {
        if (!open) return;
        open = false;
        clearInterval(heartbeat);
        unsubscribe();
        signal?.removeEventListener("abort", abort);
      };
      if (signal?.aborted) return abort();
      signal?.addEventListener("abort", abort);
      write(`retry: ${RETRY_MS}\n: connected\n\n`);
    },
    cancel() {
      end();
    },
  });
  return new Response(body, { headers: STREAM_HEADERS });
}
