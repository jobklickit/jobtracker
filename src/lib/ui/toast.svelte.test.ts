import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TOAST_FOLD, TOAST_LIFETIME, toast, toasts } from "./toast.svelte.ts";

const texts = () => toasts.items.map((item) => item.text);

describe("toast lifetime", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("a passing toast leaves after 10 s plus its fold", () => {
    toast("Gespeichert");
    vi.advanceTimersByTime(TOAST_LIFETIME - 1);
    expect(texts()).toEqual(["Gespeichert"]);
    vi.advanceTimersByTime(1);
    expect(texts()).toEqual([]);
  });

  it("a toast with an action stays until it is used or closed", () => {
    const run = vi.fn();
    toast("Neue Daten", "info", { label: "Aktualisieren", run });
    vi.advanceTimersByTime(TOAST_LIFETIME * 10);
    expect(texts()).toEqual(["Neue Daten"]);
    toasts.remove(toasts.items[0]!.id);
    expect(texts()).toEqual([]);
    expect(run).not.toHaveBeenCalled(); // closing is not using the action
  });

  it("a new toast replaces the passing ones and keeps those with an action", () => {
    toast("Erste");
    toast("Rückgängig möglich", "success", { label: "Rückgängig", run: () => {} });
    toast("Zweite");
    expect(texts()).toEqual(["Rückgängig möglich", "Zweite"]);
    toast("Dritte", "error");
    expect(toasts.items.map(({ text, kind }) => `${kind}:${text}`)).toEqual([
      "success:Rückgängig möglich",
      "error:Dritte",
    ]);
    // The replaced toast's timer is gone with it: the newest one keeps its full lifetime.
    vi.advanceTimersByTime(TOAST_LIFETIME - 1);
    expect(texts()).toEqual(["Rückgängig möglich", "Dritte"]);
  });

  it("flash messages are appended, and the next component toast replaces them", () => {
    toast("Gespeichert");
    toasts.flash([
      { text: "Bewerbung angelegt", kind: "success" },
      { text: "Diese Stelle ist schon gespeichert.", kind: "info" },
    ]);
    expect(texts()).toEqual(["Gespeichert", "Bewerbung angelegt", "Diese Stelle ist schon gespeichert."]);
    toasts.flash([]);
    expect(texts()).toHaveLength(3);
    toast("Kopiert");
    expect(texts()).toEqual(["Kopiert"]);
  });

  it("a click folds a toast away at once, also one with an action", () => {
    toast("Neue Daten", "info", { label: "Aktualisieren", run: () => {} });
    toast("Gespeichert");
    const [sticky] = toasts.items.filter((item) => item.action);
    toasts.fold(sticky!.id);
    expect(toasts.items.find((item) => item.id === sticky!.id)?.leaving).toBe(true);
    vi.advanceTimersByTime(TOAST_FOLD);
    expect(texts()).toEqual(["Gespeichert"]);
    // A passing toast folded after a while leaves after the fold, not at the end of its lifetime.
    vi.advanceTimersByTime(5_000);
    toasts.fold(toasts.items[0]!.id);
    vi.advanceTimersByTime(TOAST_FOLD);
    expect(texts()).toEqual([]);
  });
});
