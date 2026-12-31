// Stelle hinzufügen, the page: header, and the tab kept in the address as a shallow history entry (`?step=`, absent
// for Link), with the other query parameters kept and an action name left by a save without JavaScript dropped.
import { describe, expect, it, vi } from "vitest";
import { all, find, render } from "#lib/ui/test/render.ts";
import Page from "./+page.svelte";

const nav = vi.hoisted(() => ({
  calls: [] as [string, unknown][],
  page: { url: new URL("http://app.test/jobs/new"), state: {} as Record<string, unknown> },
}));

vi.mock("$app/forms", () => ({ enhance: () => ({ destroy() {} }), applyAction: async () => {} }));
vi.mock("$app/navigation", () => ({
  goto: async (url: string, options: unknown) => void nav.calls.push([url, options]),
}));
vi.mock("$app/state", () => ({ page: nav.page }));

type Props = Parameters<typeof Page>[1];

function mountPage(address: string, data: Partial<Props["data"]> = {}, state: Record<string, unknown> = {}) {
  nav.calls = [];
  nav.page.url = new URL(`http://app.test${address}`);
  nav.page.state = state;
  const full = { url: "", step: "link", shortcut: false, ...data } as Props["data"];
  return render(Page, { data: full, form: null, params: {} } as unknown as Props);
}

const tab = (label: string) => all<HTMLButtonElement>("[role=tab]").find((item) => item.textContent === label)!;

describe("Stelle hinzufügen page", () => {
  it("has its title, subtitle and the way to Jobs", () => {
    mountPage("/jobs/new");
    expect(find("h1").textContent?.trim()).toBe("Stelle hinzufügen");
    expect(find(".subtitle").textContent).toBe("Per Link, als Text, von Hand oder viele auf einmal.");
    expect(find<HTMLAnchorElement>(".page-header a").getAttribute("href")).toBe("/entdecken");
  });

  it("writes the tab into the address without reloading and keeps the link and the shortcut", () => {
    mountPage("/jobs/new?url=https%3A%2F%2Fexample.com%2Fjob&via=shortcut", {
      url: "https://example.com/job",
      shortcut: true,
    });
    tab("Text einfügen").click();
    tab("Link").click();
    expect(nav.calls).toEqual([
      [
        "/jobs/new?url=https%3A%2F%2Fexample.com%2Fjob&via=shortcut&step=text",
        { shallow: true, state: { step: "text" } },
      ],
      ["/jobs/new?url=https%3A%2F%2Fexample.com%2Fjob&via=shortcut", { shallow: true, state: { step: "link" } }],
    ]);
  });

  it("drops the action name a save without JavaScript left in the address", () => {
    mountPage("/jobs/new?/save&step=form", { step: "form" });
    tab("Link").click();
    expect(nav.calls).toEqual([["/jobs/new", { shallow: true, state: { step: "link" } }]]);
  });

  it("opens the tab of the history entry, else the one from ?step=", () => {
    mountPage("/jobs/new?step=form", { step: "form" }, { step: "text" });
    expect(find("[role=tab][aria-selected=true]").textContent).toBe("Text einfügen");
    document.body.innerHTML = "";
    mountPage("/jobs/new?step=form", { step: "form" });
    expect(find("[role=tab][aria-selected=true]").textContent).toBe("Von Hand");
  });
});
