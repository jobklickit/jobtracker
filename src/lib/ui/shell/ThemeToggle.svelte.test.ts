// The theme toggle switches and remembers the theme.
import { flushSync } from "svelte";
import { describe, expect, it } from "vitest";
import { setTheme } from "../theme.ts";
import { find, render } from "../test/render.ts";
import ThemeToggle from "./ThemeToggle.svelte";

describe("ThemeToggle", () => {
  it("switches and remembers the theme", () => {
    render(ThemeToggle, {});
    const button = find("#theme-toggle");
    expect(button.getAttribute("aria-label")).toBe("Dunkles Design an/aus");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    button.click();
    flushSync();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(window.localStorage.getItem("theme")).toBe("dark");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    button.click();
    flushSync();
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(button.getAttribute("aria-pressed")).toBe("false");
  });

  it("follows a theme chosen elsewhere (Einstellungen, Darstellung)", () => {
    render(ThemeToggle, {});
    setTheme("dark");
    flushSync();
    expect(find("#theme-toggle").getAttribute("aria-pressed")).toBe("true");
    setTheme("system");
    flushSync();
    expect(window.localStorage.getItem("theme")).toBeNull();
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });
});
