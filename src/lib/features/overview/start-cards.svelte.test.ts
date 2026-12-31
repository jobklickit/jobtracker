// Start's three cards: Als Nächstes with
// "Auf morgen", Diese Woche with "Ziel ändern", Für dich erledigt with its review sheets and Rückgängig. The form
// actions are faked (../notes/fake-actions.ts); a successful write "reloads" by replacing the props, as Start's
// load would.
import { flushSync } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextItem } from "#lib/server/features/planner/rules.ts";
import type { StartCards as Cards } from "#lib/server/features/planner/start.ts";
import { all, cleanup, find, render } from "../../ui/test/render.ts";
import { toasts } from "../../ui/toast.svelte.ts";
import { FakeActions, type, until } from "../notes/fake-actions.ts";
import { nextView, weeklyLine } from "./cards.ts";
import StartCards from "./StartCards.svelte";

const actions = new FakeActions();
vi.mock("$app/forms", () => ({ deserialize: (text: string) => JSON.parse(text) }));
vi.mock("$app/navigation", () => ({ invalidateAll: async () => actions.refresh(), goto: async () => {} }));

beforeEach(() => {
  actions.posted = [];
  actions.respond = () => ({ type: "success", data: {} });
  actions.refresh = () => {};
  vi.stubGlobal("fetch", actions.fetch);
  window.localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

const TODAY = "2026-12-03";
const feed = (fields: Partial<Cards["feed"]> = {}): Cards["feed"] => ({
  followUp: [],
  offline: [],
  tasks: { ids: [], items: [] },
  suggestions: { count: 0, best: null },
  ...fields,
});
const cards = (fields: Partial<Cards> = {}): Cards => ({
  next: [],
  weekly: {
    goal: 3,
    count: 2,
    weeks: [44, 45, 46, 47, 48, 49].map((week, i) => ({ week, count: [1, 2, 3, 1, 4, 2][i]!, current: week === 49 })),
    pick: { jobId: 9, company: "Bayer" },
  },
  feed: feed(),
  ...fields,
});

const task: NextItem = {
  kind: "task",
  key: "task-5",
  taskId: 5,
  jobId: 1,
  title: "Gehalt recherchieren",
  company: "Zeta",
  jobTitle: "Engineer",
  due: TODAY,
};
const draft: NextItem = {
  kind: "draft",
  key: "doc-3",
  jobId: 2,
  documentId: 3,
  documentKind: "letter",
  documentTitle: "",
  company: "Ipsen",
  jobTitle: "Manager",
  updatedAt: new Date("2026-12-02T10:00:00Z"),
  progress: { done: 2, total: 5 },
};
const start: NextItem = {
  kind: "start",
  key: "job-4",
  jobId: 4,
  company: "Bayer",
  jobTitle: "Intern",
  deadlineDays: 9,
  fit: 0.75,
};

let props: { cards: Cards; today: string; hasJobs: boolean };
function setup(initial: Cards, { today = TODAY, hasJobs = true } = {}) {
  cleanup();
  const state = $state({ cards: initial, today, hasJobs });
  props = state;
  render(StartCards, props);
}
const button = (label: string, root: ParentNode = document) =>
  all<HTMLButtonElement>("button", root).find((b) => b.textContent?.trim() === label);
const sheet = () => find<HTMLDialogElement>("dialog.edit-sheet[open]");
const confirm = () => find<HTMLButtonElement>("dialog.edit-sheet[open] button[type=submit]");

describe("cards.ts", () => {
  it("words the candidates and the week", () => {
    expect(nextView({ ...task, due: "2026-12-01" }, TODAY)).toMatchObject({ when: "Fällig seit 01.12.", late: true });
    expect(nextView({ ...start, deadlineDays: 0 }, TODAY).when).toBe("Frist heute");
    expect(nextView({ ...start, deadlineDays: 1 }, TODAY).when).toBe("Frist morgen");
    expect(nextView({ ...start, deadlineDays: null }, TODAY).when).toBe("Passung 6/8");
    expect(nextView({ ...start, deadlineDays: null, fit: null, company: "" }, TODAY)).toMatchObject({
      when: "",
      title: "Bewerbung starten",
    });
    expect(nextView({ ...draft, updatedAt: new Date("2026-11-20T10:00:00Z") }, TODAY).when).toBe("Zuletzt 20.11.");
    expect(nextView({ ...draft, documentKind: "formal", company: "" }, TODAY).title).toBe(
      "Formeller Brief für Manager fertigstellen",
    );
    expect([0, 1, 2, 5, 7].map((left) => weeklyLine({ goal: 7, count: 7 - left }))).toEqual([
      "Wochenziel erreicht.",
      "Noch eine bis zum Ziel.",
      "Noch zwei bis zum Ziel.",
      "Noch fünf bis zum Ziel.",
      "Noch 7 bis zum Ziel.",
    ]);
  });
});

describe("Als Nächstes", () => {
  it("a task moves to tomorrow; a draft is put off until tomorrow here", async () => {
    setup(cards({ next: [task, draft, start] }));
    expect(find(".next-title").textContent?.trim()).toBe("Gehalt recherchieren");
    expect(find(".next-when").textContent).toBe("Fällig heute");
    expect(find(".next-go").getAttribute("href")).toBe("/jobs/1#action-5");
    actions.refresh = () => void (props.cards = cards({ next: [draft, start] }));
    find(".next-later").click();
    flushSync();
    await until(() => find(".next-title").textContent?.includes("Motivationsschreiben"));
    expect(actions.posted).toEqual([
      { url: "/jobs/1/tasks?/reschedule", action: "reschedule", fields: { id: "5", due_date: "2026-12-04" } },
    ]);
    expect(toasts.items.map((t) => t.text)).toContain("Auf morgen verschoben.");

    setup(cards({ next: [draft, start] }));
    expect(find(".next-title").textContent?.trim()).toBe("Motivationsschreiben für Ipsen fertigstellen");
    expect(find(".next-go").textContent?.trim()).toBe("Weiterschreiben");
    expect(find(".next-go").getAttribute("href")).toBe("/jobs/2?doc=3#kommunikation");
    expect(find(".next-when").textContent).toBe("Zuletzt gestern");
    expect(find(".next-steps").getAttribute("aria-label")).toBe("2 von 5 Abschnitten geschrieben");
    expect(all(".next-steps span.done")).toHaveLength(2);
    find(".next-later").click();
    flushSync();
    expect(actions.posted).toHaveLength(1);
    expect(find(".next-title").textContent?.trim()).toBe("Bewerbung bei Bayer starten");
    expect(find(".next-when").textContent).toBe("Frist in 9 Tagen");
    expect(JSON.parse(window.localStorage.getItem("start-later")!)).toEqual({ "doc-3": TODAY });
    // Still put off on the next visit today, back tomorrow.
    setup(cards({ next: [draft, start] }));
    await until(() => find(".next-title").textContent?.trim() === "Bewerbung bei Bayer starten");
    setup(cards({ next: [draft, start] }), { today: "2026-12-04" });
    expect(find(".next-title").textContent).toMatch(/Motivationsschreiben für Ipsen fertigstellen/);
  });

  it("a failed move says so and keeps the task", async () => {
    setup(cards({ next: [task] }));
    actions.respond = () => "network";
    find(".next-later").click();
    await until(() => toasts.items.some((t) => t.kind === "error"));
    expect(find(".next-title").textContent?.trim()).toBe("Gehalt recherchieren");
    expect(find<HTMLButtonElement>(".next-later").disabled).toBe(false);
  });

  it("nothing to do: Jobs, or the first job to save; without JavaScript a plain post", () => {
    setup(cards());
    expect(find(".next-title").textContent?.trim()).toBe("Gerade ist nichts dringend");
    expect(find(".next-go").getAttribute("href")).toBe("/entdecken");
    setup(cards(), { hasJobs: false });
    expect(find(".next-title").textContent?.trim()).toBe("Speichere deine erste Stelle");
    expect(find(".next-go").getAttribute("href")).toBe("/jobs/new");
    setup(cards({ next: [task] }));
    const form = find(".next-later").closest("form")!;
    expect(form.getAttribute("action")).toBe("/jobs/1/tasks?/reschedule&from=start");
    expect(Object.fromEntries(new FormData(form))).toEqual({ id: "5", due_date: "2026-12-04" });
  });
});

describe("Diese Woche", () => {
  it("count against the goal, six weeks, no averages, Ziel ändern", async () => {
    setup(cards());
    const card = find(".wk-card");
    expect(card.textContent).toMatch(/2\s*von 3 Bewerbungen/);
    expect(card.textContent).toMatch(/Noch eine bis zum Ziel\. Die Bayer-Bewerbung würde passen\./);
    expect(find(".wk-pick a").getAttribute("href")).toBe("/jobs/9");
    expect(card.textContent).not.toMatch(/Ø/);
    expect(find(".wk-fig").getAttribute("aria-label")).toBe(
      "Bewerbungen pro Woche: KW 44: 1, KW 45: 2, KW 46: 3, KW 47: 1, KW 48: 4, KW 49 (diese Woche): 2. Ziel: 3 pro Woche.",
    );
    expect(all(".chart .dot")).toHaveLength(6);
    expect(all(".chart .dot").at(-1)!.classList.contains("now")).toBe(true);
    expect(find(".goal-label").textContent).toBe("Ziel 3");
    expect(find(".goal-label").style.top).toBe("35%"); // 95 - 3/4 * 80 of the 100-high viewBox

    find(".wk-link").click();
    flushSync();
    const field = find<HTMLInputElement>("#weekly-goal");
    type(field, "25");
    find<HTMLButtonElement>("#goal-form button[type=submit]").click();
    flushSync();
    expect(sheet().textContent).toContain("Gib eine Zahl zwischen 1 und 20 an.");
    expect(actions.posted).toHaveLength(0);
    type(field, "5");
    find<HTMLButtonElement>("#goal-form button[type=submit]").click();
    await until(() => !document.querySelector("dialog.edit-sheet[open]"));
    expect(actions.posted[0]).toMatchObject({ url: "/start?/weeklyGoal", fields: { goal: "5" } });
    expect(toasts.items.map((t) => t.text)).toContain("Wochenziel gespeichert.");
  });
});

describe("Für dich erledigt", () => {
  const full = () =>
    cards({
      feed: feed({
        followUp: [
          { jobId: 2, company: "UKT", title: "Hilfskraft", days: 34 },
          { jobId: 3, company: "MPI", title: "RA", days: 31 },
        ],
        offline: [{ jobId: 6, company: "DB Systel", title: "Engineer", days: 3 }],
        tasks: {
          ids: [7, 8, 9],
          items: [{ id: 7, title: "Unterlagen nachreichen", company: "sync2brain", reason: "rejected" }],
        },
      }),
    });

  it("the search agents' new finds sit between follow-ups and offline ads and lead to Jobs", () => {
    setup(
      cards({
        feed: feed({
          followUp: [{ jobId: 2, company: "UKT", title: "Hilfskraft", days: 34 }],
          suggestions: { count: 4, best: { company: "Fraunhofer IPA", fit: 5 } },
          offline: [{ jobId: 6, company: "DB Systel", title: "Engineer", days: 3 }],
        }),
      }),
    );
    expect(all(".feed-row").map((row) => row.dataset.kind)).toEqual(["mail", "jobs", "offline"]);
    expect(find(".feed-row[data-kind=jobs]").textContent).toMatch(
      /4 neue passende Stellen\s*Am besten: Fraunhofer IPA, 5 von 8/,
    );
    const pill = find<HTMLAnchorElement>(".feed-row[data-kind=jobs] .feed-pill");
    expect(pill.tagName).toBe("A");
    expect(pill.getAttribute("href")).toBe("/entdecken");
    expect(pill.textContent).toBe("Ansehen");
    expect(find(".feed-count").textContent).toBe("3 warten auf dich");

    document.body.innerHTML = "";
    setup(cards({ feed: feed({ suggestions: { count: 1, best: null } }) }));
    expect(find(".feed-row[data-kind=jobs]").textContent).toMatch(/1 neue passende Stelle\s*Von deinen Suchagenten/);
  });

  it("one row per kind, a KI pill, offline ads archived and restored, old tasks ticked off", async () => {
    setup(full());
    expect(find(".feed-head .ai-tag")).toBeTruthy();
    expect(find(".feed-count").textContent).toBe("3 warten auf dich");
    expect(all(".feed-row").map((row) => row.dataset.kind)).toEqual(["mail", "offline", "tasks"]);
    expect(find(".feed-row[data-kind=mail]").textContent).toMatch(/2 Bewerbungen zum Nachfassen\s*UKT, MPI/);
    expect(find(".feed-row[data-kind=offline]").textContent).toMatch(
      /1 Anzeige offline\s*Archivieren, z\. B\. DB Systel/,
    );
    expect(find(".feed-row[data-kind=tasks]").textContent).toMatch(/3 alte Aufgaben/);

    // Offline ads: preselected, archived on confirm, Rückgängig restores.
    find(".feed-row[data-kind=offline] .feed-pill").click();
    flushSync();
    expect(find(".edit-sheet[open] .ai-tag")).toBeTruthy();
    expect(sheet().textContent).toMatch(/DB Systel, offline seit 3 Tagen/);
    expect(find<HTMLInputElement>(".edit-sheet .review-check").checked).toBe(true);
    expect(confirm().textContent?.trim()).toBe("1 archivieren");
    const archived = { ...full(), feed: { ...full().feed, offline: [] } };
    actions.refresh = () => void (props.cards = archived);
    confirm().click();
    await until(() => document.querySelector(".feed-row[data-kind=offline].done"));
    expect(actions.posted.at(-1)).toMatchObject({ url: "/start?/archive", fields: { ids: "6" } });
    expect(find(".feed-row[data-kind=offline]").textContent).toMatch(/1 Bewerbung archiviert/);
    expect(toasts.items.map((t) => t.text)).toContain("1 Bewerbung archiviert.");
    actions.refresh = () => {};
    find(".feed-row[data-kind=offline] .feed-pill").click();
    await until(() => !document.querySelector(".feed-row[data-kind=offline].done"));
    expect(actions.posted.at(-1)).toMatchObject({ url: "/start?/restore", fields: { ids: "6" } });

    // Old tasks: the ones not listed by name are ticked off too; one can be kept.
    find(".feed-row[data-kind=tasks] .feed-pill").click();
    flushSync();
    expect(sheet().textContent).toMatch(/sync2brain, Absage/);
    expect(find(".review-more").textContent).toMatch(/und 2 weitere ähnliche Aufgaben/);
    expect(confirm().textContent?.trim()).toBe("3 abhaken");
    find<HTMLInputElement>(".edit-sheet .review-check").click();
    flushSync();
    expect(confirm().textContent?.trim()).toBe("2 abhaken");
    confirm().click();
    await until(() => document.querySelector(".feed-row[data-kind=tasks].done"));
    expect(actions.posted.at(-1)).toMatchObject({ url: "/start?/tasks", fields: { ids: "8,9", done: "true" } });
  });

  it("follow-ups are drafted only when their sheet opens, then marked and undone", async () => {
    setup(full());
    expect(actions.posted).toHaveLength(0); // nothing drafted in the background
    actions.respond = (post) =>
      post.url.startsWith("/jobs/2/")
        ? {
            type: "success",
            data: {
              op: "followUp",
              draft: {
                url: "/jobs/2?doc=8#kommunikation",
                text: "Sehr geehrte Damen und Herren, …",
                to: "jobs@ukt.de",
                subject: "Nachfrage",
              },
            },
          }
        : { type: "failure", status: 400, data: { errors: { __all__: ["Kein KI-Zugang."] } } };
    find(".feed-row[data-kind=mail] .feed-pill").click();
    flushSync();
    expect(sheet().textContent).toContain(
      "jobklick hat für jede Bewerbung eine kurze Nachfrage geschrieben. Öffne sie in deinem E-Mail-Programm",
    );
    await until(() => actions.posted.length === 2 && document.querySelector(".review-error"));
    // One after the other, each job's own action.
    expect(actions.posted.map((post) => post.url)).toEqual([
      "/jobs/2/documents?/followUp",
      "/jobs/3/documents?/followUp",
    ]);
    expect(find(".review-body").textContent).toMatch(/Sehr geehrte Damen und Herren/);
    expect(sheet().textContent).toMatch(/An: jobs@ukt\.de/);
    expect(find(".review-links a").getAttribute("href")).toMatch(/^mailto:jobs%40ukt\.de\?subject=Nachfrage&body=Sehr/);
    expect(all<HTMLAnchorElement>(".review-links a")[1]!.getAttribute("href")).toBe("/jobs/2?doc=8#kommunikation");
    expect(find(".review-error").textContent).toMatch(/^\s*Kein KI-Zugang\. Du kannst trotzdem selbst nachfassen/);
    // Without a draft the user can still follow up by hand and tick it off.
    const checks = all<HTMLInputElement>(".edit-sheet .review-check");
    expect(checks.map((check) => [check.checked, check.disabled])).toEqual([
      [true, false],
      [false, false],
    ]);
    expect(confirm().textContent?.trim()).toBe("1 als nachgefasst markieren");

    // Reopening drafts only what is missing.
    find<HTMLButtonElement>(".edit-sheet .sheet-close").click();
    flushSync();
    find(".feed-row[data-kind=mail] .feed-pill").click();
    await until(() => actions.posted.length === 3 && document.querySelector(".review-error"));
    expect(actions.posted.at(-1)!.url).toBe("/jobs/3/documents?/followUp");
    expect(all<HTMLInputElement>(".edit-sheet .review-check:checked")).toHaveLength(1);

    const rest = { ...full(), feed: { ...full().feed, followUp: [full().feed.followUp[1]!] } };
    actions.respond = () => ({ type: "success", data: {} });
    actions.refresh = () => void (props.cards = rest);
    confirm().click();
    await until(() => document.querySelector(".feed-row[data-kind=mail].done"));
    expect(actions.posted.at(-1)).toMatchObject({ url: "/start?/followUp", fields: { ids: "2", done: "true" } });
    expect(all(".feed-row[data-kind=mail]").map((row) => row.classList.contains("done"))).toEqual([true, false]);
    expect(all(".feed-row[data-kind=mail]")[1]!.textContent).toMatch(/1 Bewerbung zum Nachfassen\s*MPI/);
    expect(find(".feed-count").textContent).toBe("3 warten auf dich");
    expect(all(".feed-row")).toHaveLength(3);
    expect(find(".feed-more").textContent).toBe("1 weitere anzeigen");
    find(".feed-more").click();
    flushSync();
    expect(all(".feed-row")).toHaveLength(4);
    find(".feed-row[data-kind=mail].done .feed-pill").click();
    await until(() => !document.querySelector(".feed-row[data-kind=mail].done"));
    expect(actions.posted.at(-1)).toMatchObject({ url: "/start?/followUp", fields: { ids: "2", done: "false" } });
  });

  it("a refused confirm keeps the sheet open and says so; nothing to do says so too", async () => {
    setup(full());
    find(".feed-row[data-kind=offline] .feed-pill").click();
    flushSync();
    actions.respond = () => ({
      type: "failure",
      status: 400,
      data: { errors: { ids: ["Keine Bewerbung ausgewählt."] } },
    });
    confirm().click();
    await until(() => sheet().textContent?.includes("Keine Bewerbung ausgewählt."));
    expect(document.querySelector(".feed-row.done")).toBeNull();
    setup(cards());
    expect(find(".feed-empty").textContent).toBe(
      "Gerade gibt es nichts aufzuräumen. Was jobklick für dich vorbereitet, steht hier.",
    );
    expect(find(".feed-count").textContent).toBe("Alles erledigt");
    expect(button("Prüfen")).toBeUndefined();
  });
});
