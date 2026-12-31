// The per-user fan-out in the web process: each open event stream subscribes for its user; the listener hands every
// notification to the streams of the user it names, and nobody else.
import type { LiveEvent } from "../../live/topics.ts";

/**
 * An event for the page; `sync`: events may have been missed, so the page should re-read everything; `close`: the
 * process is shutting down, so the stream ends (the browser reconnects to the next one).
 */
export type LiveMessage = { kind: "event"; event: LiveEvent } | { kind: "sync" } | { kind: "close" };

type Send = (message: LiveMessage) => void;

const streams = new Map<number, Set<Send>>();

/** Open streams per user (one per tab); /events refuses more, so one account cannot hold unbounded connections. */
export const MAX_STREAMS_PER_USER = 20;

/** Registers one stream of `userId`. Returns the unsubscribe function. */
export function subscribe(userId: number, send: Send): () => void {
  let own = streams.get(userId);
  if (!own) streams.set(userId, (own = new Set()));
  own.add(send);
  return () => {
    own.delete(send);
    if (!own.size && streams.get(userId) === own) streams.delete(userId);
  };
}

/** Hands `event` to every open stream of `userId`. */
export function publish(userId: number, event: LiveEvent): void {
  for (const send of streams.get(userId) ?? []) send({ kind: "event", event });
}

/** Tells every open stream to catch up (after the listener lost its connection). */
export function broadcastSync(): void {
  for (const own of streams.values()) for (const send of own) send({ kind: "sync" });
}

/** Ends every open stream (shutdown). */
export function closeAll(): void {
  // Each stream unsubscribes while this runs; deleting from a Set or Map during iteration is safe.
  for (const own of streams.values()) for (const send of own) send({ kind: "close" });
}

/** The number of open streams, of one user or of everyone (tests, diagnostics). */
export function openStreams(userId?: number): number {
  if (userId !== undefined) return streams.get(userId)?.size ?? 0;
  let count = 0;
  for (const own of streams.values()) count += own.size;
  return count;
}
