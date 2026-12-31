// The browser's live-update stream: each event re-runs the loads of its topic, a reconnect or `sync` re-reads
// everything, a refused stream is reopened with a growing delay, and stopping closes it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REOPEN_MAX_MS, REOPEN_MIN_MS, startLive } from "./client.ts";

const navigation = vi.hoisted(() => ({ invalidate: vi.fn(async () => {}), invalidateAll: vi.fn(async () => {}) }));
vi.mock("$app/navigation", () => navigation);

class FakeEventSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static opened: FakeEventSource[] = [];
  readyState = FakeEventSource.CONNECTING;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(readonly url: string) {
    super();
    FakeEventSource.opened.push(this);
  }
  open() {
    this.readyState = FakeEventSource.OPEN;
    this.onopen?.(new Event("open"));
  }
  message(data: string, type = "message") {
    const event = new MessageEvent(type, { data });
    if (type === "message") this.onmessage?.(event);
    else this.dispatchEvent(event);
  }
  /** The connection dropped: the browser retries by itself (CONNECTING) or gave up (CLOSED). */
  fail(readyState: number) {
    this.readyState = readyState;
    this.onerror?.(new Event("error"));
  }
  close() {
    this.readyState = FakeEventSource.CLOSED;
  }
}

const latest = () => FakeEventSource.opened.at(-1)!;
const settle = () => Promise.resolve();

let stop: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", FakeEventSource);
  FakeEventSource.opened = [];
  navigation.invalidate.mockClear();
  navigation.invalidateAll.mockClear();
  stop = startLive();
});
afterEach(() => {
  stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("live updates in the browser", () => {
  it("opens one stream and re-runs the loads of an event's topic", async () => {
    expect(FakeEventSource.opened.map((source) => source.url)).toEqual(["/events"]);
    latest().open();
    expect(navigation.invalidateAll).not.toHaveBeenCalled();

    latest().message(JSON.stringify({ topic: "job", id: 7 }));
    await settle();
    expect(navigation.invalidate.mock.calls).toEqual([["job:7"], ["app:overview"]]);

    navigation.invalidate.mockClear();
    latest().message(JSON.stringify({ topic: "suggestions" }));
    await settle();
    expect(navigation.invalidate.mock.calls).toEqual([["app:suggestions"]]);
  });

  it("re-runs each load once for events that arrive together", async () => {
    latest().open();
    latest().message(JSON.stringify({ topic: "job", id: 7 }));
    latest().message(JSON.stringify({ topic: "job", id: 7 }));
    latest().message(JSON.stringify({ topic: "overview" }));
    await settle();
    expect(navigation.invalidate.mock.calls).toEqual([["job:7"], ["app:overview"]]);
  });

  it("ignores malformed and unknown events", async () => {
    latest().open();
    for (const data of ["", "nope", "{}", '{"topic":"toString"}', '{"topic":"job","id":"7"}', "[1]"])
      latest().message(data);
    await settle();
    expect(navigation.invalidate).not.toHaveBeenCalled();
  });

  it("catches up after the browser reconnected, and on sync", async () => {
    latest().open();
    latest().fail(FakeEventSource.CONNECTING);
    expect(FakeEventSource.opened).toHaveLength(1); // the browser reconnects this one itself
    latest().open();
    expect(navigation.invalidateAll).toHaveBeenCalledTimes(1);
    latest().message("{}", "sync");
    expect(navigation.invalidateAll).toHaveBeenCalledTimes(2);
  });

  it("reopens a refused stream after a growing delay, and catches up once open", async () => {
    latest().open();
    latest().fail(FakeEventSource.CLOSED);
    await vi.advanceTimersByTimeAsync(REOPEN_MIN_MS - 1);
    expect(FakeEventSource.opened).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeEventSource.opened).toHaveLength(2);
    latest().fail(FakeEventSource.CLOSED);
    await vi.advanceTimersByTimeAsync(REOPEN_MIN_MS * 2);
    expect(FakeEventSource.opened).toHaveLength(3);
    latest().open();
    expect(navigation.invalidateAll).toHaveBeenCalledTimes(1);
    // Opened again: the delay starts small again; it never exceeds the maximum.
    for (let i = 0; i < 10; i += 1) {
      latest().fail(FakeEventSource.CLOSED);
      await vi.advanceTimersByTimeAsync(REOPEN_MAX_MS);
    }
    expect(FakeEventSource.opened).toHaveLength(13);
  });

  it("closes the stream when stopped and opens nothing more", async () => {
    latest().open();
    stop();
    expect(latest().readyState).toBe(FakeEventSource.CLOSED);

    stop = startLive();
    latest().fail(FakeEventSource.CLOSED);
    stop();
    await vi.advanceTimersByTimeAsync(REOPEN_MAX_MS);
    expect(FakeEventSource.opened).toHaveLength(2);
  });
});
