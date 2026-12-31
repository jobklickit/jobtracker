// Start's head and list: header, rows, groups, folding, "Alle N anzeigen",
// Sortieren, the search and ?offline=1. Als Nächstes, Diese Woche and Für dich erledigt are not
// built yet.
import { flushSync } from "svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OverviewJob } from "#lib/server/features/jobs/overview.ts";
import { all, find, render } from "#lib/ui/test/render.ts";
import JobList from "./JobList.svelte";
import StartHeader from "./StartHeader.svelte";
import { initials, isoWeek, progressText } from "./list.ts";

const navigation = vi.hoisted(() => ({
  replaceState: vi.fn((url: URL | string) => window.history.replaceState(null, "", url)),
}));
vi.mock("$app/navigation", () => navigation);
vi.mock("$app/state", () => ({ page: { state: {} } }));

const GROUP_OF = { NEW: "saved", APPLIED: "wait", INTERVIEW: "now", OFFER: "now", REJECTED: "done" } as const;

function job(id: number, fields: Partial<OverviewJob> = {}): OverviewJob {
  const status = fields.status ?? "NEW";
  return {
    id,
    title: `Engineer ${id}`,
    company: id === 1 ? "Zeta" : "[Demo] Alpha",
    location: "Berlin",
    host: "",
    status,
    tags: ["Python"],
    archived: false,
    offline: false,
    processing: false,
    createdAt: new Date(`2026-11-${10 + id}T12:00:00Z`),
    updatedAt: new Date(`2026-11-${10 + id}T12:00:00Z`),
    applicationDate: null,
    interest: null,
    fit: null,
    progress: { kind: "saved", days: 5 },
    ...fields,
    group: fields.group ?? (fields.offline ? "offline" : GROUP_OF[status]),
  };
}
const fit = (have: number) => have / 8;

function list(jobs: OverviewJob[], props: { q?: string; status?: string; offline?: boolean } = {}) {
  return render(JobList, { jobs, ...props });
}
const rows = () => all<HTMLAnchorElement>(".row");
const toggle = (id: string) => find<HTMLButtonElement>(`.group[data-group=${id}] .group-toggle`);
const ids = (id: string) =>
  all<HTMLAnchorElement>(`.group[data-group=${id}] .row`).map((row) => Number(row.getAttribute("href")?.slice(6)));
const hint = (id: string) => find(`.group[data-group=${id}] .group-hint`).textContent;
function click(element: HTMLElement) {
  element.click();
  flushSync();
}
function type(value: string) {
  const input = find<HTMLInputElement>("input[name=q]");
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
}
function choose(value: string) {
  const select = find<HTMLSelectElement>("select[name=sort]");
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  flushSync();
}

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  navigation.replaceState.mockClear();
});

describe("Start header", () => {
  it("shows the long date, the ISO week, a greeting by the hour and the phone's add button", () => {
    render(StartHeader, { today: "2026-12-03", hour: 19, firstName: "Ada" });
    expect(find("h1").textContent?.trim()).toBe("Guten Abend, Ada.");
    expect(find(".start-date").textContent).toMatch(/Donnerstag, 3\. Dezember/);
    expect(find(".week-pill").textContent).toBe("KW 49");
    expect(find(".start-head").textContent).not.toMatch(/·/); // no middots
    expect(find(".add-btn").getAttribute("href")).toBe("/jobs/new");
    expect(find(".add-btn").getAttribute("aria-label")).toBe("Stelle hinzufügen");
  });

  it("greets by the hour, with or without a first name", () => {
    const greet = (hour: number, firstName = "") => {
      document.body.innerHTML = "";
      render(StartHeader, { today: "2026-12-03", hour, firstName });
      return find("h1").textContent?.trim();
    };
    expect(greet(8)).toBe("Guten Morgen.");
    expect(greet(5, "Ada")).toBe("Guten Morgen, Ada.");
    expect(greet(11)).toBe("Guten Tag.");
    expect(greet(17)).toBe("Guten Tag.");
    expect(greet(18)).toBe("Guten Abend.");
    expect(greet(4)).toBe("Guten Abend.");
  });

  it("counts ISO weeks across the turn of the year", () => {
    expect(isoWeek("2026-01-01")).toBe(1);
    expect(isoWeek("2027-01-01")).toBe(53);
    expect(isoWeek("2024-12-30")).toBe(1);
  });
});

describe("Start list", () => {
  it("renders rows without a fetch; external text is escaped; Archiv starts folded", () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    list([job(1, { title: "<img src=x onerror=alert(1)>", fit: fit(6), interest: 2 }), job(2, { archived: true })]);
    expect(fetch).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(1);
    expect(document.querySelector(".row img")).toBeNull();
    expect(find(".title-text").textContent).toMatch(/<img/);
    expect(find(".avatar").textContent).toBe("ZE");
    expect(find(".row-place").textContent).toBe("Zeta, Berlin");
    expect(find(".fit").textContent).toBe("6/8");
    expect(find(".fit").title).toBe("Passung 6 von 8");
    expect(find(".fit").classList).toContain("good");
    expect(document.querySelector(".fav[aria-label=Favorit]")).not.toBeNull();
    expect(find(".track").getAttribute("aria-label")).toBe("Status: Gemerkt");
    expect(find(".row").getAttribute("href")).toBe("/jobs/1");
    expect(find("#" + CSS.escape(find("section.start-list").getAttribute("aria-labelledby")!)).textContent).toBe(
      "Bewerbungen",
    );
    expect(find(".list-count").textContent).toBe("2");
    // Gone with the redesign: quick note, status tabs, table header, bulk select, row menus.
    for (const gone of ["dialog.quick-note", ".pill[data-status]", ".lhead", ".select-toggle", ".row-menu"])
      expect(document.querySelector(gone), gone).toBeNull();
    fetch.mockRestore();
  });

  it("falls back to the host and then a placeholder title; a fit below 5/8 is plain; no fit leaves room", () => {
    list([job(1, { title: "", host: "jobs.example.com", fit: fit(4) }), job(2, { title: "", company: "" })]);
    expect(all(".title-text").map((el) => el.textContent)).toEqual(["jobs.example.com", "Stelle ohne Titel"]);
    expect(find(".fit").classList).not.toContain("good");
    expect(all(".fit-none")).toHaveLength(1);
    expect(all(".row-place").map((el) => el.textContent)).toEqual(["Zeta, Berlin", "Berlin"]);
    expect(all(".avatar").map((el) => el.textContent)).toEqual(["ZE", "?"]);
  });

  it("shows the status line by urgency and 'Wird ausgewertet …' while processing", () => {
    list([
      job(1, { status: "INTERVIEW", progress: { kind: "interview" } }),
      job(2, { status: "APPLIED", progress: { kind: "followUp", days: 32 } }),
      job(3, { group: "now", progress: { kind: "deadline", days: 1 } }),
      job(4, { processing: true }),
      job(5, { status: "REJECTED", progress: { kind: "rejected", withdrawn: true } }),
    ]);
    click(toggle("archiv"));
    const status = (id: number) => find(`.row[href="/jobs/${id}"] .row-progress .row-status`);
    expect([status(1).textContent, status(1).dataset.tone]).toEqual(["Im Gespräch", "ink"]);
    expect([status(2).textContent, status(2).dataset.tone]).toEqual(["32 Tage ohne Antwort", "danger"]);
    expect([status(3).textContent, status(3).dataset.tone]).toEqual(["Frist morgen", "warn"]);
    expect([status(4).textContent, status(4).dataset.tone]).toEqual(["Wird ausgewertet …", "muted"]);
    expect([status(5).textContent, status(5).dataset.tone]).toEqual(["Zurückgezogen", "muted"]);
    // The phone's copy under the place says the same.
    expect(find('.row[href="/jobs/2"] .row-main .row-status').textContent).toBe("32 Tage ohne Antwort");
    expect(find('.row[href="/jobs/5"] .track').getAttribute("aria-label")).toBe("Abgeschlossen");
    expect(find('.row[href="/jobs/1"] .track').getAttribute("aria-label")).toBe("Status: Gespräch");
    expect(all('.row[href="/jobs/1"] .track span.done')).toHaveLength(2);
    expect(all('.row[href="/jobs/1"] .track span.current')).toHaveLength(1);
  });

  it("names every progress fact", () => {
    expect(
      [
        { kind: "archived" },
        { kind: "rejected", withdrawn: false },
        { kind: "rejected", withdrawn: true },
        { kind: "offline" },
        { kind: "followUp", days: 14 },
        { kind: "deadline", days: 0 },
        { kind: "deadline", days: 1 },
        { kind: "deadline", days: 9 },
        { kind: "overdue", count: 1 },
        { kind: "overdue", count: 3 },
        { kind: "offer" },
        { kind: "interview" },
        { kind: "applied", days: 0 },
        { kind: "applied", days: 1 },
        { kind: "applied", days: 6 },
        { kind: "draft" },
        { kind: "saved", days: 0 },
        { kind: "saved", days: 12 },
      ].map((progress) => progressText(progress as OverviewJob["progress"])),
    ).toEqual([
      "Archiviert",
      "Absage",
      "Zurückgezogen",
      "Anzeige offline",
      "14 Tage ohne Antwort",
      "Frist heute",
      "Frist morgen",
      "Frist in 9 Tagen",
      "1 Aufgabe überfällig",
      "3 Aufgaben überfällig",
      "Angebot erhalten",
      "Im Gespräch",
      "Beworben heute",
      "Beworben gestern",
      "Beworben vor 6 Tagen",
      "Entwurf angefangen",
      "Gemerkt heute",
      "Gemerkt vor 12 Tagen",
    ]);
    expect(initials({ company: "[Demo] deutsche bahn" })).toBe("DB");
    expect(initials({ company: "", title: "" })).toBe("?");
  });

  it("four groups in their own order; Archiv folded and remembered; Alle N anzeigen", async () => {
    const jobs = [
      job(1, { status: "INTERVIEW" }),
      job(2, { status: "APPLIED", applicationDate: "2026-11-20" }),
      job(3, { status: "APPLIED", applicationDate: "2026-11-01" }),
      job(4, { fit: fit(3) }),
      job(5, { fit: fit(7) }),
      job(6),
      job(7, { status: "REJECTED", updatedAt: new Date("2026-11-01T00:00:00Z") }),
      job(8, { offline: true, updatedAt: new Date("2026-11-30T00:00:00Z") }),
      job(9, { archived: true, updatedAt: new Date("2026-11-15T00:00:00Z") }),
    ];
    list(jobs);
    expect(all(".group").map((group) => group.dataset.group)).toEqual(["need", "wait", "saved", "archiv"]);
    expect(all(".group").map((group) => group.getAttribute("aria-label"))).toEqual([
      "Braucht dich",
      "Wartet auf Antwort",
      "Gemerkt",
      "Archiv",
    ]);
    expect(toggle("need").textContent).toMatch(/Braucht dich\s*1\s*Dringendstes zuerst/);
    expect(toggle("saved").textContent).toMatch(/Gemerkt\s*3\s*Beste Passung zuerst/);
    expect(toggle("archiv").getAttribute("aria-expanded")).toBe("false");
    expect(ids("archiv")).toEqual([]);
    expect(ids("wait")).toEqual([3, 2]); // longest wait first
    expect(ids("saved")).toEqual([5, 4, 6]); // best Passung first
    click(toggle("archiv"));
    expect(ids("archiv")).toEqual([8, 9, 7]); // newest first
    expect(find(".group[data-group=archiv] .row").classList).toContain("closed");
    expect(JSON.parse(window.localStorage.getItem("start-folded-groups")!)).toEqual([]);
    click(toggle("need"));
    expect(JSON.parse(window.localStorage.getItem("start-folded-groups")!)).toEqual(["need"]);

    // The next visit restores the folding.
    document.body.innerHTML = "";
    list(jobs);
    expect(toggle("need").getAttribute("aria-expanded")).toBe("false");
    expect(toggle("archiv").getAttribute("aria-expanded")).toBe("true");

    // More than five: "Alle N anzeigen", not remembered.
    window.localStorage.clear();
    document.body.innerHTML = "";
    list(Array.from({ length: 7 }, (_, i) => job(i + 1)));
    expect(rows()).toHaveLength(5);
    expect(find(".group-more").textContent).toBe("Alle 7 anzeigen");
    click(find(".group-more"));
    expect(rows()).toHaveLength(7);
    expect(document.querySelector(".group-more")).toBeNull();
  });

  it("ignores a broken folding value", () => {
    window.localStorage.setItem("start-folded-groups", "{kaputt");
    list([job(1), job(2, { archived: true })]);
    expect(toggle("archiv").getAttribute("aria-expanded")).toBe("false");
    window.localStorage.setItem("start-folded-groups", JSON.stringify(["egal", "saved"]));
    document.body.innerHTML = "";
    list([job(1), job(2, { archived: true })]);
    expect(toggle("saved").getAttribute("aria-expanded")).toBe("false");
    expect(toggle("archiv").getAttribute("aria-expanded")).toBe("true");
  });

  it("Sortieren: Passung, Fortschritt and Firma A–Z inside each group, remembered, with search and Alle N", () => {
    const jobs = [
      job(1, { company: "Zeta", fit: fit(3), createdAt: new Date("2026-11-02T00:00:00Z") }),
      job(2, { company: "äpfel GmbH", title: "B", createdAt: new Date("2026-11-20T00:00:00Z") }),
      job(3, { company: "Bosch", fit: fit(7), createdAt: new Date("2026-11-05T00:00:00Z") }),
      job(4, { company: "Äpfel GmbH", title: "A", fit: fit(5) }), // created 2026-11-14
      job(5, { company: "", title: "Ohne Firma", createdAt: new Date("2026-11-30T00:00:00Z") }),
      job(6, { company: "Alpha", fit: fit(5), createdAt: new Date("2026-11-01T00:00:00Z") }),
      job(7, { status: "APPLIED", company: "Yps", applicationDate: "2026-11-01" }),
      job(8, { status: "APPLIED", company: "Bau", applicationDate: "2026-11-20" }),
    ];
    list(jobs);
    const select = find<HTMLSelectElement>("select[name=sort]");
    expect(select.closest("label")?.textContent).toMatch(/^Sortieren/); // a labelled control
    expect(all("option", select).map((option) => option.textContent)).toEqual([
      "Empfohlen",
      "Passung",
      "Fortschritt",
      "Firma A–Z",
    ]);
    expect(select.value).toBe("empfohlen");
    click(find(".group[data-group=saved] .group-more"));
    // Empfohlen: each group's own order (Gemerkt: best Passung, ties in the server's order).
    expect(ids("saved")).toEqual([3, 4, 6, 1, 2, 5]);
    expect(ids("wait")).toEqual([7, 8]);
    expect(hint("wait")).toBe("Längste Wartezeit zuerst");

    choose("passung");
    expect(ids("saved")).toEqual([3, 4, 6, 1, 2, 5]); // without Passung last
    expect(hint("saved")).toBe("Beste Passung zuerst");
    expect(window.localStorage.getItem("start-sort")).toBe("passung");

    choose("fortschritt");
    expect(ids("saved")).toEqual([3, 4, 6, 1, 2, 5]); // all Gemerkt: the group's order stays
    expect(hint("saved")).toBe("Weiteste zuerst");

    choose("az");
    expect(ids("saved")).toEqual([6, 4, 2, 3, 1, 5]); // Ä as A, then the title; no company last
    expect(ids("wait")).toEqual([8, 7]); // the groups stay
    expect(hint("wait")).toBe("Firma A–Z");

    // With the search: only the hits, in the chosen order.
    type("gmbh");
    expect(ids("saved")).toEqual([4, 2]);
    type("");

    // Remembered on the next visit; five rows, then Alle N anzeigen in the same order.
    document.body.innerHTML = "";
    list(jobs);
    expect(find<HTMLSelectElement>("select[name=sort]").value).toBe("az");
    expect(ids("saved")).toEqual([6, 4, 2, 3, 1]);
    click(find(".group[data-group=saved] .group-more"));
    expect(ids("saved")).toEqual([6, 4, 2, 3, 1, 5]);

    // A choice that no longer exists (Datum) falls back to Empfohlen.
    window.localStorage.setItem("start-sort", "datum");
    document.body.innerHTML = "";
    list(jobs);
    expect(find<HTMLSelectElement>("select[name=sort]").value).toBe("empfohlen");

    // A broken stored value falls back to Empfohlen.
    window.localStorage.setItem("start-sort", "egal");
    document.body.innerHTML = "";
    list(jobs);
    expect(find<HTMLSelectElement>("select[name=sort]").value).toBe("empfohlen");
    expect(hint("wait")).toBe("Längste Wartezeit zuerst");
    expect(ids("wait")).toEqual([7, 8]);
  });

  it("status tabs: counts, one flat list per status in the chosen order, ?status= kept, Alle brings the groups back", () => {
    const jobs = [
      job(1, { fit: fit(3) }),
      job(2, { fit: fit(7) }),
      job(3, { status: "APPLIED", applicationDate: "2026-11-01" }),
      job(4, { status: "INTERVIEW", progress: { kind: "interview" } }),
      job(5, { status: "OFFER", progress: { kind: "offer" } }),
      job(6, { status: "REJECTED", progress: { kind: "rejected", withdrawn: false } }),
      job(7, { archived: true }),
      job(8, { group: "now", progress: { kind: "deadline", days: 3 } }),
    ];
    list(jobs);
    const tabs = () => all<HTMLButtonElement>("[role=tab]");
    const tab = (label: string) => tabs().find((button) => button.textContent?.startsWith(label))!;
    const flatIds = () =>
      all<HTMLAnchorElement>(".rows[data-status] .row").map((row) => Number(row.getAttribute("href")?.slice(6)));
    expect(find("[role=tablist]").getAttribute("aria-label")).toBe("Nach Status filtern");
    expect(tabs().map((button) => button.textContent)).toEqual([
      "Alle 8",
      "Gemerkt 3",
      "Beworben 1",
      "Gespräch 1",
      "Angebot 1",
      "Archiv 2",
    ]);
    expect(tab("Alle").getAttribute("aria-selected")).toBe("true");
    expect(find(".list-count").textContent).toBe("8");
    expect(find("[role=tabpanel]").getAttribute("aria-labelledby")).toBe("start-status-tab-alle");

    // Gemerkt: one list without group heads, Empfohlen reads the groups top to bottom.
    click(tab("Gemerkt"));
    expect(all(".group")).toHaveLength(0);
    expect(flatIds()).toEqual([8, 2, 1]);
    expect(find(".list-count").textContent).toBe("3");
    expect(window.location.search).toBe("?status=gemerkt");

    // Archiv: archived and rejected, newest first, muted.
    click(tab("Archiv"));
    expect(flatIds()).toEqual([7, 6]);
    expect(all(".rows[data-status] .row").every((row) => row.classList.contains("closed"))).toBe(true);

    // The search narrows the tab; the counts on the tabs stay.
    type("nichts");
    expect(find(".list-empty").textContent?.trim()).toBe("Keine Bewerbung passt zu „nichts“.");
    expect(find(".list-count").textContent).toBe("0");
    expect(tab("Archiv").textContent).toBe("Archiv 2");
    expect(window.location.search).toBe("?status=archiv&q=nichts");
    type("");

    // Fortschritt: furthest stage first, in a tab and inside the groups.
    click(tab("Alle"));
    expect(window.location.search).toBe("");
    expect(ids("need")).toEqual([4, 5, 8]); // the server's order
    choose("fortschritt");
    expect(ids("need")).toEqual([5, 4, 8]);
  });

  it("starts on ?status=; an empty status says so, an unknown one shows Alle; Alle N anzeigen in a tab", () => {
    list([job(1)], { status: "angebot" });
    expect(find("[role=tab][aria-selected=true]").textContent).toBe("Angebot 0");
    expect(find(".list-empty").textContent?.trim()).toBe("Noch keine Bewerbung im Status Angebot.");

    document.body.innerHTML = "";
    list([job(1)], { status: "egal" });
    expect(find("[role=tab][aria-selected=true]").textContent).toBe("Alle 1");
    expect(all(".group")).toHaveLength(1);

    document.body.innerHTML = "";
    list(
      Array.from({ length: 7 }, (_, i) => job(i + 1)),
      { status: "gemerkt" },
    );
    expect(rows()).toHaveLength(5);
    expect(find(".group-more").textContent).toBe("Alle 7 anzeigen");
    click(find(".group-more"));
    expect(rows()).toHaveLength(7);
    expect(document.querySelector(".group-more")).toBeNull();
  });

  it("the search filters across groups in the browser and keeps ?q= current", () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    list([
      job(1),
      job(2, { title: "Designer", status: "APPLIED", tags: ["UX"] }),
      job(3, { archived: true, title: "Designer alt" }),
    ]);
    type("design");
    expect(all(".row .title-text").map((el) => el.textContent)).toEqual(["Designer", "Designer alt"]);
    expect(all(".group").map((group) => group.dataset.group)).toEqual(["wait", "archiv"]); // folded groups open
    expect(window.location.search).toBe("?q=design");
    type("ux");
    expect(all(".row .title-text").map((el) => el.textContent)).toEqual(["Designer"]); // tags count
    type("nichts");
    expect(rows()).toHaveLength(0);
    expect(find(".list-empty").textContent).toMatch(/Keine Bewerbung passt zu „nichts“/);
    type("  ");
    expect(window.location.search).toBe("");
    expect(navigation.replaceState).toHaveBeenCalledTimes(4);
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  it("starts with ?q= and searches every row of a group", () => {
    list(
      Array.from({ length: 7 }, (_, i) => job(i + 1)),
      { q: "engineer" },
    );
    expect(find<HTMLInputElement>("input[name=q]").value).toBe("engineer");
    expect(rows()).toHaveLength(7);
    expect(document.querySelector(".group-more")).toBeNull();
  });

  it("?offline=1 opens the Archiv and ignores the remembered folding", () => {
    window.localStorage.setItem("start-folded-groups", JSON.stringify(["archiv"]));
    list([job(1, { offline: true })], { offline: true });
    expect(toggle("archiv").getAttribute("aria-expanded")).toBe("true");
    expect(find(".row-status").textContent).toBe("Gemerkt vor 5 Tagen");
  });

  it("without jobs: the empty state with Stelle hinzufügen", () => {
    list([]);
    expect(find(".list-empty").textContent?.replace(/\s+/g, " ")).toMatch(
      /Noch nichts gespeichert\. Mach auf einer Stellenanzeige einen Rechtsklick und wähle Job speichern, oder leg eine Bewerbung von Hand an\./,
    );
    expect(find(".list-empty a.btn-primary").getAttribute("href")).toBe("/jobs/new");
    expect(find(".list-empty a.btn-primary").textContent?.trim()).toBe("Stelle hinzufügen");
    expect(all(".group")).toHaveLength(0);
  });
});
