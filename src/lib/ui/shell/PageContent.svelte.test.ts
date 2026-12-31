import { tick } from "svelte";
import { describe, expect, it, vi } from "vitest";
import { pageContent } from "../../server/http/page-content.ts";
import { find, html, render } from "../test/render.ts";
import PageContent from "./PageContent.svelte";

const url = new URL("https://example.test/?q=Berlin");
const event = { url, request: new Request(url), isDataRequest: false };

describe("signed-in page content", () => {
  it("renders fast reads inline", async () => {
    expect(await pageContent(event, Promise.resolve("ready"))).toEqual({ content: "ready", fallback: null });
  });

  it("streams a slow read with a fallback that keeps search parameters", async () => {
    vi.useFakeTimers();
    try {
      let resolve!: (value: string) => void;
      const read = new Promise<string>((done) => (resolve = done));
      const load = pageContent(event, read);
      await vi.advanceTimersByTimeAsync(120);
      const data = await load;
      expect(data.content).toBe(read);
      expect(data.fallback).toBe("?q=Berlin&vollstaendig=1");
      render(PageContent, { data, title: "Start", children: html("<h1>Bereit</h1>") });
      expect(find("[role=status]").textContent).toContain("Start");
      resolve("ready");
      await tick();
      expect(find("h1").textContent).toBe("Bereit");
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for the final value on refreshes, form posts and the no-script fallback", async () => {
    vi.useFakeTimers();
    try {
      const read = new Promise<string>((resolve) => setTimeout(() => resolve("ready"), 300));
      const loads = [
        pageContent({ ...event, isDataRequest: true }, read),
        pageContent({ ...event, request: new Request(url, { method: "POST" }) }, read),
        pageContent({ ...event, url: new URL("?vollstaendig=1", url) }, read),
      ];
      await vi.advanceTimersByTimeAsync(300);
      for (const load of loads) expect(await load).toEqual({ content: "ready", fallback: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers a full reload after a delayed failure", async () => {
    const data = { content: Promise.reject(new Error("private")), fallback: "?vollstaendig=1" };
    render(PageContent, { data, title: "Start", children: html("<h1>Bereit</h1>") });
    await tick();
    expect(find("[role=alert] a").getAttribute("href")).toBe(data.fallback);
    expect(find("[role=alert]").textContent).not.toContain("private");
  });
});
