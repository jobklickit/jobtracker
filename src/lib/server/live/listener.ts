// The web process's one LISTEN connection: a dedicated client outside the pool (a pooled connection would be handed
// back and lose its LISTEN). Started by the first event stream; reconnects with a doubling delay after it is lost,
// then tells every stream to catch up, since notifications sent meanwhile are gone. On shutdown the streams end first
// (an open stream would hold the HTTP server's graceful close until its timeout), then the connection closes.
import pg from "pg";
import { env } from "../env.ts";
import { parseLiveEvent } from "../../live/topics.ts";
import { broadcastSync, closeAll, publish } from "./hub.ts";
import { CHANNEL } from "./notify.ts";

/** Reconnect delays in ms; tests shorten them. */
export const listenerSettings = { minDelay: 1_000, maxDelay: 30_000 };

let started: Promise<void> | undefined;
let client: pg.Client | undefined;
let retry: ReturnType<typeof setTimeout> | undefined;
let failures = 0;
let connectedBefore = false;
let stopped = false;
/** Bumped by `stopListening`, so a connect still in flight from before is discarded. */
let generation = 0;
const dropped = new WeakSet<pg.Client>();

/**
 * Starts listening, once per process. Resolves when the first attempt connected or failed; after a failure the
 * listener keeps retrying in the background, so callers never wait for the database to come back.
 */
export function listen(): Promise<void> {
  if (!started) {
    stopped = false;
    started = connect();
    onShutdown();
  }
  return started;
}

let hooked = false;

/**
 * adapter-node closes the HTTP server on SIGTERM/SIGINT, then emits `sveltekit:shutdown`. The streams end on the
 * signal, but only where the process already handles it: a listener of our own would swallow Ctrl+C in `vite dev`.
 */
function onShutdown() {
  if (hooked) return;
  hooked = true;
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    if (process.listenerCount(signal)) process.once(signal, closeAll);
  process.once("sveltekit:shutdown" as never, () => {
    closeAll();
    void stopListening();
  });
}

/** Whether the LISTEN connection is up (diagnostics, tests). */
export function listening(): boolean {
  return client !== undefined;
}

async function connect(): Promise<void> {
  retry = undefined;
  const own = generation;
  const next = new pg.Client({ ...env.postgres, application_name: "jobklickit-live" });
  next.on("notification", ({ channel, payload }) => {
    if (channel === CHANNEL && payload) deliver(payload);
  });
  next.on("error", (error) => lost(next, own, error));
  next.on("end", () => lost(next, own));
  try {
    await next.connect();
    await next.query(`listen ${CHANNEL}`);
  } catch (error) {
    lost(next, own, error);
    return;
  }
  if (stopped || own !== generation || dropped.has(next)) {
    await next.end().catch(() => {});
    return;
  }
  client = next;
  const missed = connectedBefore || failures > 0;
  connectedBefore = true;
  failures = 0;
  if (missed) broadcastSync();
}

function deliver(payload: string) {
  const event = parseLiveEvent(payload);
  const userId = event && (JSON.parse(payload) as { userId?: unknown }).userId;
  if (!event || typeof userId !== "number") return console.warn("live: ignored a malformed notification", payload);
  publish(userId, event);
}

function lost(which: pg.Client, own: number, error?: unknown) {
  if (dropped.has(which)) return;
  dropped.add(which);
  if (client === which) client = undefined;
  void which.end().catch(() => {});
  if (stopped || own !== generation) return;
  failures += 1;
  const delay = Math.min(listenerSettings.maxDelay, listenerSettings.minDelay * 2 ** (failures - 1));
  console.warn(`live: LISTEN connection lost, retrying in ${delay} ms`, error ?? "");
  clearTimeout(retry);
  retry = setTimeout(() => void connect(), delay);
}

/** Stops listening (shutdown, tests). A later `listen()` starts afresh. */
export async function stopListening(): Promise<void> {
  stopped = true;
  generation += 1;
  clearTimeout(retry);
  retry = undefined;
  const current = client;
  client = undefined;
  started = undefined;
  failures = 0;
  connectedBefore = false;
  if (current) {
    dropped.add(current);
    await current.end().catch(() => {});
  }
}
