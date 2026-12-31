// The Start page: head and list from the load, and the refresh when the tab is shown again (old
// Overview.svelte:155-183). Nothing polls while a listing is processed: live updates re-run the load.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OverviewJob } from "#lib/server/features/jobs/overview.ts";
import { find, render } from "#lib/ui/test/render.ts";
import Page from "./+page.svelte";

const navigation = vi.hoisted(() => ({ invalidate: vi.fn(async () => {}), replaceState: vi.fn() }));
vi.mock("$app/navigation", () => navigation);
vi.mock("$app/state", () => ({ page: { state: {} } }));

type Props = Parameters<typeof Page>[1];

const job = (fields: Partial<OverviewJob> = {}): OverviewJob => ({
  id: 1,
  title: "Engineer",
  company: "Acme",
  location: "Berlin",
  host: "",
  status: "NEW",
  tags: [],
  archived: false,
  offline: false,
  processing: false,
  createdAt: new Date("2026-12-01T12:00:00Z"),
  updatedAt: new Date("2026-12-01T12:00:00Z"),
  applicationDate: null,
  interest: null,
  fit: null,
  group: "saved",
  progress: { kind: "saved", days: 2 },
  ...fields,
});

function mountStart(jobs: OverviewJob[]) {
  const data = {
    shell: { firstName: "Ada" },
    fallback: null,
    content: {
      today: "2026-12-03",
      hour: 9,
      jobs,
      q: "",
      offline: false,
      cards: {
        next: [],
        weekly: { goal: 3, count: 0, weeks: [], pick: null },
        feed: { followUp: [], offline: [], tasks: { ids: [], items: [] }, suggestions: { count: 0, best: null } },
      },
    },
  } as unknown as Props["data"];
  return render(Page, { data, params: {} } as unknown as Props);
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
}

describe("Start page", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    navigation.invalidate.mockClear();
    setVisibility("visible");
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders the head and the list from the load", () => {
    mountStart([job()]);
    expect(find("h1").textContent?.trim()).toBe("Guten Morgen, Ada.");
    expect(find(".row .title-text").textContent).toBe("Engineer");
  });

  it("reloads when the tab is shown again, not while it is hidden", () => {
    mountStart([job()]);
    setVisibility("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(navigation.invalidate).not.toHaveBeenCalled();
    setVisibility("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(navigation.invalidate).toHaveBeenCalledWith("app:overview");
    vi.advanceTimersByTime(20_000);
    expect(navigation.invalidate).toHaveBeenCalledTimes(1); // nothing is processing: no timer
  });

  it("does not poll while a listing is processed: live updates re-run the load (src/lib/live/)", () => {
    mountStart([job({ processing: true })]);
    expect(find(".row-progress .row-status").textContent).toBe("Wird ausgewertet …");
    vi.advanceTimersByTime(60_000);
    expect(navigation.invalidate).not.toHaveBeenCalled();
  });
});
