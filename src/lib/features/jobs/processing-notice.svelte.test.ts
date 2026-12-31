// The job page's processing notice (the message of old lib/jobPage.ts JobPageHub.start). The page no longer polls:
// no timer runs, whatever the flag says; live updates re-run the load instead (src/lib/live/client.svelte.test.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toasts } from "../../ui/toast.svelte.ts";
import { PROCESSING, ProcessingNotice } from "./processing-notice.svelte.ts";

let processing: boolean;

beforeEach(() => {
  vi.useFakeTimers();
  processing = true;
});
afterEach(() => vi.useRealTimers());

const said = () => toasts.items.filter((item) => item.text === PROCESSING && item.kind === "info").length;

describe("processing notice", () => {
  it("says once that the job is processing, and again only for a later run", () => {
    const notice = new ProcessingNotice(() => processing);
    notice.check();
    expect(said()).toBe(1);
    const first = toasts.items[0]!.id;
    notice.check();
    expect(toasts.items.map((item) => item.id)).toEqual([first]);
    processing = false;
    notice.check();
    processing = true;
    notice.check();
    // A new toast, replacing the passing one.
    expect(said()).toBe(1);
    expect(toasts.items[0]!.id).not.toBe(first);
  });

  it("says nothing for a job that is not processing and starts no timer", () => {
    processing = false;
    new ProcessingNotice(() => processing).check();
    expect(toasts.items).toHaveLength(0);
    processing = true;
    new ProcessingNotice(() => processing).check();
    // Only the toast's own fold timer; nothing re-reads the page.
    expect(vi.getTimerCount()).toBeLessThanOrEqual(1);
  });
});
