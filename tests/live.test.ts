// Live updates end to end: `notify` → the web process's LISTEN connection → the per-user fan-out
// → the user's server-sent-event stream, and nobody else's. Plus the stream's heartbeat and cleanup, the listener's
// reconnect, and the jobs tasks that notify.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveJob } from "../src/lib/server/features/jobs/intake.ts";
import { fetchSettings, fetchTask, parseTask } from "../src/lib/server/features/jobs/tasks.ts";
import { closeAll, openStreams } from "../src/lib/server/live/hub.ts";
import { listenerSettings, listening, stopListening } from "../src/lib/server/live/listener.ts";
import { notify } from "../src/lib/server/live/notify.ts";
import { eventStream, HEARTBEAT_MS } from "../src/lib/server/live/stream.ts";
import { drain, stopBoss } from "../src/lib/server/queue/boss.ts";
import { GET } from "../src/routes/events/+server.ts";
import { createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

type User = Awaited<ReturnType<typeof createUser>>;
interface Received {
  event: string;
  data: string;
}

/** A tab's stream: what it received so far, read block by block. */
class Tab {
  #buffer = "";
  // A read that outlived a `next` timeout; the following `next` takes its chunk.
  #reading: Promise<ReadableStreamReadResult<string>> | undefined;
  readonly controller = new AbortController();
  reader!: ReadableStreamDefaultReader<string>;
  response!: Response;

  static async open(user: User | null) {
    const tab = new Tab();
    tab.response = await GET({
      locals: { user: user ? ctxFor(user).user : null, session: null },
      request: new Request("http://app.test/events", { signal: tab.controller.signal }),
    } as never);
    tab.reader = tab.response.body!.pipeThrough(new TextDecoderStream()).getReader();
    return tab;
  }

  /** The next block that is an event (comments skipped), or null after `ms` without one. */
  async next(ms = 2_000): Promise<Received | null> {
    const deadline = Date.now() + ms;
    for (;;) {
      const end = this.#buffer.indexOf("\n\n");
      if (end >= 0) {
        const block = this.#buffer.slice(0, end);
        this.#buffer = this.#buffer.slice(end + 2);
        const lines = block.split("\n").filter((line) => !line.startsWith(":") && !line.startsWith("retry:"));
        if (!lines.length) continue;
        const field = (name: string) =>
          lines.filter((line) => line.startsWith(`${name}: `)).map((line) => line.slice(name.length + 2));
        return { event: field("event")[0] ?? "message", data: field("data").join("\n") };
      }
      const left = deadline - Date.now();
      if (left <= 0) return null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      this.#reading ??= this.reader.read();
      const chunk = await Promise.race([
        this.#reading,
        new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), left))),
      ]);
      clearTimeout(timer);
      if (chunk === null) return null;
      this.#reading = undefined;
      if (chunk.done) throw new Error("stream ended");
      this.#buffer += chunk.value;
    }
  }

  close() {
    return this.reader.cancel();
  }
}

const message = (body: object) => ({ event: "message", data: JSON.stringify(body) });

let tabs: Tab[] = [];
async function open(user: User | null) {
  const tab = await Tab.open(user);
  tabs.push(tab);
  return tab;
}

afterEach(async () => {
  for (const tab of tabs.splice(0)) await tab.close().catch(() => {});
  vi.useRealTimers();
});
afterAll(async () => {
  await stopListening();
  await stopBoss({ graceful: false });
});

describe("the event stream", () => {
  it("is for signed-in users only", async () => {
    await expect(
      GET({ locals: { user: null, session: null }, request: new Request("http://app.test/events") } as never),
    ).rejects.toMatchObject({ status: 401 });
  });

  it("answers with event-stream headers and opens with the retry delay", async () => {
    const tab = await open(await createUser());
    expect(tab.response.status).toBe(200);
    expect(Object.fromEntries(tab.response.headers)).toMatchObject({
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    });
    const { value } = await tab.reader.read();
    expect(value).toBe("retry: 3000\n: connected\n\n");
  });

  it("delivers a notification to every tab of its user and to no other user", async () => {
    const [ada, bob] = [await createUser(), await createUser()];
    const [adaOne, adaTwo, bobs] = [await open(ada), await open(ada), await open(bob)];
    expect(openStreams(ada.id)).toBe(2);

    await notify(db, { userId: ada.id, topic: "job", id: 42 });
    await notify(db, { userId: bob.id, topic: "overview" });

    expect(await adaOne.next()).toEqual(message({ topic: "job", id: 42 }));
    expect(await adaTwo.next()).toEqual(message({ topic: "job", id: 42 }));
    // Bob's first event is his own: Ada's never reached him.
    expect(await bobs.next()).toEqual(message({ topic: "overview" }));
    expect(await adaOne.next(300)).toBeNull();
  });

  it("sends a notification made in a transaction on commit, and never after a rollback", async () => {
    const ada = await createUser();
    const tab = await open(ada);
    await db
      .transaction(async (tx) => {
        await notify(tx, { userId: ada.id, topic: "job", id: 1 });
        throw new Error("rolled back");
      })
      .catch(() => {});
    await db.transaction(async (tx) => {
      await notify(tx, { userId: ada.id, topic: "job", id: 2 });
      // Not before the commit.
      expect(await tab.next(300)).toBeNull();
      // The same notification twice in one transaction arrives once.
      await notify(tx, { userId: ada.id, topic: "job", id: 2 });
    });
    expect(await tab.next()).toEqual(message({ topic: "job", id: 2 }));
    expect(await tab.next(300)).toBeNull();
  });

  it("ignores malformed notifications", async () => {
    const ada = await createUser();
    const tab = await open(ada);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const payload of ["nope", JSON.stringify({ userId: ada.id, topic: "nope" }), JSON.stringify({ topic: "job" })])
      await db.execute(sql`select pg_notify('jobklickit_live', ${payload})`);
    await notify(db, { userId: ada.id, topic: "notes" });
    expect(await tab.next()).toEqual(message({ topic: "notes" }));
    expect(warn).toHaveBeenCalledTimes(3);
    warn.mockRestore();
  });

  it("ends the subscription when the tab closes or the request is aborted", async () => {
    const ada = await createUser();
    const closing = await open(ada);
    const aborting = await open(ada);
    expect(openStreams(ada.id)).toBe(2);
    await closing.close();
    // The cancel travels through the text decoder to the body.
    await vi.waitFor(() => expect(openStreams(ada.id)).toBe(1));
    aborting.controller.abort();
    expect(openStreams(ada.id)).toBe(0);
    expect(await aborting.reader.read()).toMatchObject({ done: false }); // the opening lines were still queued
    expect(await aborting.reader.read()).toEqual({ done: true, value: undefined });
  });

  it("ends every stream on shutdown, so the HTTP server can close", async () => {
    const [ada, bob] = [await createUser(), await createUser()];
    const both = [await open(ada), await open(bob)];
    closeAll();
    expect(openStreams()).toBe(0);
    for (const tab of both) await expect(tab.next()).rejects.toThrow("stream ended");
  });
});

describe("heartbeat", () => {
  it("writes a comment every 25 seconds and stops with the stream", async () => {
    vi.useFakeTimers();
    const response = eventStream(999_999);
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    expect((await reader.read()).value).toBe("retry: 3000\n: connected\n\n");
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS - 1);
    const pending = reader.read();
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).value).toBe(": ping\n\n");
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect((await reader.read()).value).toBe(": ping\n\n");
    expect(vi.getTimerCount()).toBe(1);
    await reader.cancel();
    // The cancel travels through the text decoder to the body.
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0));
    expect(openStreams(999_999)).toBe(0);
  });
});

describe("the LISTEN connection", () => {
  beforeEach(() => {
    listenerSettings.minDelay = 50;
  });
  afterEach(() => {
    listenerSettings.minDelay = 1_000;
  });

  it("reconnects after it was lost and tells every stream to catch up", async () => {
    const ada = await createUser();
    const tab = await open(ada);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await db.execute(
      sql`select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'jobklickit-live'`,
    );
    expect(await tab.next(5_000)).toEqual({ event: "sync", data: "{}" });
    expect(listening()).toBe(true);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    await notify(db, { userId: ada.id, topic: "planner" });
    expect(await tab.next()).toEqual(message({ topic: "planner" }));
  });
});

describe("jobs tasks", () => {
  let server: http.Server;
  let status = 200;

  beforeEach(async () => {
    server = http.createServer((_req, res) =>
      res
        .writeHead(status, { "content-type": "text/html; charset=utf-8" })
        .end("<title>Backend-Entwickler | Erbe GmbH</title><main><p>Wir suchen dich.</p></main>"),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    fetchSettings.options = {
      port: (server.address() as AddressInfo).port,
      resolve: async () => ["127.0.0.1"],
      isAllowed: () => true,
    };
  });
  afterEach(async () => {
    fetchSettings.options = {};
    status = 200;
    await drain(fetchTask, parseTask);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("notify the owner when the fetch and the parse finished", async () => {
    const ada = await createUser();
    const tab = await open(ada);
    const saved = await saveJob(ctxFor(ada), { mode: "link", source: "link", url: "http://jobs.example/stelle/1" });
    await drain(fetchTask, parseTask);
    // The fetch stored the capture, then the parse wrote the analysis.
    expect(await tab.next()).toEqual(message({ topic: "job", id: saved.id }));
    expect(await tab.next()).toEqual(message({ topic: "job", id: saved.id }));
    expect(await tab.next(300)).toBeNull();
  });

  it("notify the owner when the fetch failed", async () => {
    status = 410;
    const ada = await createUser();
    const tab = await open(ada);
    const saved = await saveJob(ctxFor(ada), { mode: "link", source: "link", url: "http://jobs.example/stelle/2" });
    await drain(fetchTask, parseTask);
    expect(await tab.next()).toEqual(message({ topic: "job", id: saved.id }));
    expect(await tab.next(300)).toBeNull();
  });
});
