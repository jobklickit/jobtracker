// The Details card's "Anfahrt" row,
// why there is no time yet and its map's styles: Leaflet is faked, its CSS and ours are
// put on the page as the build would.
import { readFileSync } from "node:fs";
import { flushSync } from "svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { all, find, render } from "../../ui/test/render.ts";
import type { JobPage } from "../../server/features/jobs/page.ts";
import { jobFixture, settle } from "./fake-actions.ts";
import JobCommute from "./JobCommute.svelte";

const leaflet = vi.hoisted(() => {
  const calls: string[] = [];
  const chain = () => ({
    addTo() {
      return this;
    },
    bindPopup() {
      return this;
    },
    bindTooltip() {
      return this;
    },
    clearLayers() {},
  });
  return {
    calls,
    module: {
      map: () => ({
        remove() {},
        invalidateSize() {},
        fitBounds: () => calls.push("fitBounds"),
        setView: () => calls.push("setView"),
      }),
      tileLayer: (url: string) => (calls.push(`tiles ${url}`), chain()),
      layerGroup: chain,
      circleMarker: () => (calls.push("job"), chain()),
      marker: () => (calls.push("home"), chain()),
      divIcon: (value: unknown) => value,
    },
  };
});
vi.mock("leaflet", () => ({ default: leaflet.module }));

const button = (label: string) =>
  all<HTMLButtonElement>(".modes button").find((item) => item.getAttribute("aria-label") === label);

function commuting(overrides: Partial<JobPage> = {}): JobPage {
  return jobFixture({
    position: { lat: 48.49, lon: 9.21 },
    home: { address: "Hauptstr. 1, 72070 Tübingen, Deutschland", city: "Tübingen", lat: 48.52, lon: 9 },
    commute: {
      minutes: 19,
      mode: "car",
      checkedAt: new Date("2026-10-31T10:00:00Z"),
      current: true,
      estimate: "current",
    },
    ...overrides,
  });
}

let props: { job: JobPage };

function mount(job: JobPage) {
  const state = $state({ job });
  props = state;
  render(JobCommute, props);
}

beforeEach(() => {
  leaflet.calls.length = 0;
});

describe("commute", () => {
  it("shows the computed time for its mode and keeps the chosen mode and focus across new page data", () => {
    mount(commuting({ preferredMode: "transit" }));
    expect(button("Auto")!.getAttribute("aria-pressed")).toBe("true");
    expect(find(".commute-value strong").textContent).toBe("19 Min.");
    expect(find(".commute-line").textContent).toMatch(/ab Tübingen/);
    expect(find<HTMLAnchorElement>(".commute-line a").href).toContain("travelmode=driving");
    expect(find(".attribution").textContent).toMatch(/Schätzung ohne Live-Verkehr, Stand 31\.10\.2026/);
    // The map and the line open under the row's chevron.
    expect(find("#commute-more").hidden).toBe(true);
    find<HTMLButtonElement>(".commute-toggle").click();
    flushSync();
    expect(find("#commute-more").hidden).toBe(false);
    expect(find(".commute-toggle").getAttribute("aria-expanded")).toBe("true");
    const transit = button("ÖPNV")!;
    transit.focus();
    transit.click();
    flushSync();
    expect(transit.getAttribute("aria-pressed")).toBe("true");
    expect(find<HTMLAnchorElement>(".commute-line a").href).toContain("travelmode=transit");
    // Minutes only for the computed mode.
    expect(document.querySelector(".commute-value strong")).toBeNull();
    expect(find(".commute-line").textContent!.replace(/\s+/g, " ")).toContain("Fahrzeit berechnet für Auto");
    props.job = { ...props.job, commute: { ...props.job.commute, minutes: 21 } };
    flushSync();
    expect(button("ÖPNV")).toBe(transit);
    expect(transit.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(transit);
  });

  it("starts with the profile's mode when no time is current", () => {
    mount(
      commuting({
        preferredMode: "transit",
        commute: { minutes: 19, mode: "car", checkedAt: null, current: false, estimate: "pending" },
      }),
    );
    expect(button("ÖPNV")!.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector(".commute-value strong")).toBeNull();
    expect(document.querySelector(".attribution")).toBeNull();
  });

  it("explains a missing map", () => {
    mount(jobFixture({ place: "" }));
    expect(find(".commute-value").textContent).toContain("Kein Ort bekannt");
    expect(find(".commute-line").textContent).toContain("Kein Stellenort angegeben.");
    props.job = jobFixture({ place: "Acme, Berlin" });
    flushSync();
    expect(find(".commute-line").textContent).toContain("Der Ort wird im Hintergrund gesucht.");
    props.job = jobFixture({ place: "Acme, Atlantis", placeLookedUp: true });
    flushSync();
    expect(find(".commute-line").textContent).toContain("„Acme, Atlantis“ wurde auf der Karte nicht gefunden.");
    props.job = commuting({ home: { address: "", city: "", lat: null, lon: null }, commute: jobFixture().commute });
    flushSync();
    expect(find(".commute-line").textContent).toContain("Ohne Heimatadresse startet Google Maps");
    expect(find<HTMLAnchorElement>(".commute-line a").href).not.toContain("origin=");
  });

  it("says why there is no travel time yet", () => {
    const waiting = (estimate: JobPage["commute"]["estimate"]) =>
      commuting({ commute: { minutes: null, mode: "car", checkedAt: null, current: false, estimate } });
    mount(waiting("needs_address"));
    const line = () => find(".commute-line span").textContent!.replace(/\s+/g, " ").trim();
    expect(line()).toBe("Heimatadresse ergänzen, um die Fahrzeit zu berechnen");
    expect(find<HTMLAnchorElement>(".commute-line span a").getAttribute("href")).toBe("/profile");
    props.job = waiting("needs_location");
    flushSync();
    expect(line()).toBe("Trag unter Angaben den Stellenort ein, um die Fahrzeit zu berechnen.");
    props.job = waiting("failed");
    flushSync();
    expect(line()).toBe("Die Fahrzeit ist aktuell nicht verfügbar. Wir versuchen es später erneut.");
    props.job = waiting("pending");
    flushSync();
    expect(line()).toBe("Die Fahrzeit wird im Hintergrund berechnet.");
    // Without openrouteservice only the map's own message remains.
    props.job = { ...waiting("off"), position: null, placeLookedUp: false };
    flushSync();
    expect(line()).toBe("Der Ort wird im Hintergrund gesucht. Die Karte erscheint nach der Verarbeitung.");
    expect(document.querySelector(".attribution")).toBeNull();
  });

  it("draws the job and home on OpenStreetMap tiles once opened", async () => {
    mount(commuting());
    await settle();
    expect(leaflet.calls).toEqual([]);
    find<HTMLButtonElement>(".commute-toggle").click();
    flushSync();
    await settle();
    expect(leaflet.calls).toEqual(["tiles https://tile.openstreetmap.org/{z}/{x}/{y}.png", "job", "home", "fitBounds"]);
  });
});

describe("map styles", () => {
  it("include Leaflet's tile positioning and the commute map's size", async () => {
    const style = document.createElement("style");
    style.textContent = ["node_modules/leaflet/dist/leaflet.css", "src/lib/features/jobs/map.css"]
      .map((path) => readFileSync(path, "utf8"))
      .join("\n");
    document.head.append(style);
    try {
      mount(commuting());
      find<HTMLButtonElement>(".commute-toggle").click();
      flushSync();
      await settle();
      const container = find(".commute-map .map");
      container.classList.add("leaflet-container");
      const pane = document.createElement("div");
      pane.className = "leaflet-pane";
      const tile = document.createElement("img");
      tile.className = "leaflet-tile";
      pane.append(tile);
      container.append(pane);
      expect(getComputedStyle(pane).position).toBe("absolute");
      expect(getComputedStyle(tile).position).toBe("absolute");
      expect(getComputedStyle(container).overflow).toBe("hidden");
      expect(getComputedStyle(container).height).toBe("150px");
    } finally {
      style.remove();
    }
  });
});
