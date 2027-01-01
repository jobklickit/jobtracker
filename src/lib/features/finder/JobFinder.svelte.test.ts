// The Jobs page's component: the list with one suggestion beside it (or in a sheet), its sources, the told line, the hand-set filters and the agent sheet, the AI's question, the agents' switch and sheet, "weitere
// laden" and a search sent back from the job database's website. The form actions are faked (notes/fake-actions.ts);
// a successful write "reloads" by replacing the `finder` prop, as the page's load would.
import { flushSync } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FinderData, OpenSuggestion, Watch } from "#lib/server/features/finder/queries.ts";
import { formatDateTime } from "../../ui/dates.ts";
import { all, find, press, render } from "../../ui/test/render.ts";
import { FakeActions, submit, type, until, type Posted } from "../notes/fake-actions.ts";
import JobFinder from "./JobFinder.svelte";

const actions = new FakeActions();
const replaced: string[] = [];
vi.mock("$app/forms", () => ({ deserialize: (text: string) => JSON.parse(text) }));
vi.mock("$app/navigation", () => ({
  invalidateAll: async () => actions.refresh(),
  goto: async () => {},
  replaceState: (url: string) => replaced.push(url),
}));

const job = (id: number, fields: Partial<OpenSuggestion> = {}): OpenSuggestion => ({
  id,
  title: `Job ${id}`,
  company: "ACME",
  location: "Berlin",
  url: `https://jobs.example/${id}`,
  snippet: "",
  tags: [],
  foundAt: new Date("2026-11-01T10:00:00Z"),
  reason: "",
  fit: "",
  agent: null,
  postedAt: null,
  check: { have: [], missing: [], wishes: [], excluded: [], source: "snippet" },
  commute: null,
  commuteChecked: false,
  glance: null,
  glancePending: false,
  glanceError: "",
  ...fields,
});

const finderOf = (fields: Partial<FinderData> = {}): FinderData => ({
  suggestions: [],
  dismissed: [],
  dismissedCount: 0,
  watches: null,
  agentMail: false,
  commuteHome: null,
  lastSearch: null,
  today: "2026-12-04",
  ...fields,
});

/** happy-dom's window: 1024px wide by default, which already is the narrow layout. */
const viewport = (width: number) =>
  (window as unknown as { happyDOM: { setViewport(size: { width: number }): void } }).happyDOM.setViewport({ width });

let props: { finder: FinderData; returnedSearch: string | null };

beforeEach(() => {
  actions.posted = [];
  actions.respond = () => ({ type: "success", data: {} });
  actions.refresh = () => {};
  replaced.length = 0;
  vi.stubGlobal("fetch", actions.fetch);
  window.confirm = () => true;
  viewport(1440);
});
afterEach(() => vi.unstubAllGlobals());

function mount(finder: Partial<FinderData>, returnedSearch: string | null = null) {
  const state = $state({ finder: finderOf(finder), returnedSearch });
  props = state;
  render(JobFinder, props);
}

/** The next write answers `data` and "reloads" the page with `finder`. */
function next(data: Record<string, unknown>, finder?: Partial<FinderData>) {
  actions.respond = () => ({ type: "success", data });
  actions.refresh = () => {
    if (finder) props.finder = { ...props.finder, ...finder };
  };
}

const button = (text: string) =>
  all<HTMLButtonElement>("button").find(
    (b) => b.textContent?.trim().startsWith(text) || b.getAttribute("aria-label") === text,
  );
const rows = () => all(".list-title").map((el) => el.textContent);
const row = (text: string) =>
  all<HTMLButtonElement>(".list-row").find((el) => el.querySelector(".list-title")?.textContent === text)!;
const title = () => document.querySelector(".card-title")?.textContent;
const last = (): Posted => actions.posted.at(-1)!;
const json = (value: string | undefined) => (value === undefined ? undefined : JSON.parse(value));

const SEARCH = {
  wish: "Python vor Ort",
  reason: "Python als Suchtext, vor Ort.",
  ai: true,
  filters: [
    { key: "q", label: "Suchtext", value: "Python", hand: false },
    { key: "remote_modes", label: "Arbeitsort", value: "Vor Ort", hand: false },
  ],
  refineUrl: "https://data.example/?q=Python&remote_modes=onsite",
  refused: "",
  matches: 7,
  query: { q: "Python", remote_modes: ["onsite"] },
  offset: 7,
  hand: {},
};

describe("Jobs", () => {
  it("lists the suggestions with one beside: Verwerfen asks why, Rückgängig, Merken and the keys", async () => {
    mount({ suggestions: [job(1), job(2), job(3)] });
    expect(title()).toBe("Job 1");
    expect(find("#list-title").textContent).toMatch(/3\s+neue Vorschläge/);
    expect(rows()).toEqual(["Job 1", "Job 2", "Job 3"]);
    expect(row("Job 1").getAttribute("aria-current")).toBe("true");

    // Verwerfen: the next one, a dark line asking why (optional) with Rückgängig.
    next({ op: "dismiss" }, { suggestions: [job(2), job(3)], dismissed: [job(1)], dismissedCount: 1 });
    button("Verwerfen")!.click();
    await until(() => title() === "Job 2");
    expect([last().action, last().fields.id, last().fields.reason]).toEqual(["dismiss", "1", ""]);
    expect(find(".told").textContent).toMatch(/Verworfen\. Ähnliches kommt seltener\. Was hat nicht gepasst\?/);
    expect(rows()).toEqual(["Job 2", "Job 3"]);

    next({ op: "restore", notice: "Wieder zum Auswählen." }, { suggestions: [job(1), job(2), job(3)], dismissed: [] });
    button("Rückgängig")!.click();
    await until(() => title() === "Job 1");
    expect(last().action).toBe("restore");
    expect(document.querySelector(".told")).toBeNull();

    next({ op: "dismiss" }, { suggestions: [job(2), job(3)], dismissed: [job(1)], dismissedCount: 1 });
    button("Verwerfen")!.click();
    await until(() => document.querySelector(".told"));
    next({ op: "reason" });
    button("Zu weit weg")!.click();
    await until(() => /Danke/.test(find(".told").textContent ?? ""));
    expect([last().action, last().fields.id, last().fields.reason]).toEqual(["reason", "1", "Zu weit weg"]);

    // A row shows that job; → merkt it.
    row("Job 3").click();
    await until(() => title() === "Job 3");
    next({ op: "take", notice: "Zu deinen Bewerbungen hinzugefügt.", jobId: 7 }, { suggestions: [job(2)] });
    press(document.body, "ArrowRight");
    await until(() => title() === "Job 2");
    expect([last().action, last().fields.id]).toEqual(["take", "3"]);
    expect(find(".told").textContent).toMatch(/Gemerkt\. Liegt jetzt in deinen Bewerbungen\./);
    expect(find(".told a").getAttribute("href")).toBe("/jobs/7");

    // The last one: all seen.
    next({ op: "dismiss" }, { suggestions: [] });
    press(document.body, "ArrowLeft");
    await until(() => document.querySelector(".all-seen"));
    expect(find(".all-seen").textContent).toMatch(/Alles gesehen.*1\s+Stelle gemerkt/s);
  });

  it("sorts by the fit and shows one source at a time", async () => {
    const check = (have: number, missing: number) => ({
      have: Array.from({ length: have }, (_, i) => `h${i}`),
      missing: Array.from({ length: missing }, (_, i) => `m${i}`),
      wishes: [],
      excluded: [],
      source: "ad" as const,
    });
    mount({
      watches: [WATCH],
      suggestions: [
        job(1, { check: check(1, 0) }),
        job(2, { check: check(1, 5), agent: 7 }),
        job(3, { check: check(7, 1) }),
        job(4, { agent: 99 }), // its agent is gone
      ],
    });
    expect(rows()).toEqual(["Job 3", "Job 1", "Job 4", "Job 2"]); // 1/1 says less than 7/8
    expect(all(".source").map((el) => el.textContent?.trim())).toEqual([
      "Alle4",
      "Aus deiner Suche3",
      "Python Berlin1",
    ]);
    button("Python Berlin")!.click();
    flushSync();
    expect([rows(), title()]).toEqual([["Job 2"], "Job 2"]);
    next({ op: "dismiss" }, { suggestions: props.finder.suggestions.filter((s) => s.id !== 2) });
    button("Verwerfen")!.click();
    await until(() => document.querySelector(".none"));
    button("Aus deiner Suche")!.click();
    flushSync();
    expect(rows()).toEqual(["Job 3", "Job 1", "Job 4"]);
  });

  it("opens the picked one in a sheet on narrow screens; the keys decide only there", async () => {
    viewport(390);
    mount({ suggestions: [job(1), job(2)] });
    expect(title()).toBeUndefined();
    press(document.body, "ArrowRight");
    expect(actions.posted).toEqual([]);
    row("Job 2").click();
    flushSync();
    expect(find<HTMLDialogElement>("dialog.job-sheet").open).toBe(true);
    expect(title()).toBe("Job 2");
    next({ op: "take", jobId: 7 }, { suggestions: [job(1)] });
    button("Merken")!.click();
    await until(() => !document.querySelector("dialog.job-sheet"));
    expect([last().fields.id, rows()]).toEqual(["2", ["Job 1"]]);
  });

  it("keeps hand-set filters ringed beside the AI's, on a new search and into the agent", async () => {
    mount({ suggestions: [job(1)], watches: [], agentMail: true, lastSearch: SEARCH });
    const chips = () => all(".chips .filter-chip").map((c) => [c.textContent?.trim(), c.classList.contains("hand")]);
    expect(find(".chips-label").textContent).toMatch(/Erkannte Filter/);
    expect(chips()).toEqual([
      ["Python", false],
      ["Vor Ort", false],
    ]);

    // "Filter": Remote, Werkstudent, 7 Tage on and off, bis 45 Min. by hand; the sheet's button searches and the
    // AI's "Vor Ort" gives way at once.
    button("Filter")!.click();
    await until(() => document.querySelector("dialog .filter-groups"));
    for (const label of ["Remote", "Werkstudent", "7 Tage", "7 Tage", "bis 45 Min."])
      all<HTMLButtonElement>("dialog .filter-group button")
        .find((b) => b.textContent?.trim() === label)!
        .click();
    flushSync();
    expect(chips()).toHaveLength(2); // nothing changes before the sheet's button
    const hand = { remote_modes: ["remote"], offer_types: ["werkstudent"], commute: "45" };
    const searched = {
      ...SEARCH,
      query: { q: "Python", remote_modes: ["remote"], offer_types: ["werkstudent"], radius_km: "35" },
      refineUrl: "https://data.example/?q=Python&remote_modes=remote&offer_types=werkstudent&radius_km=35",
      hand,
    };
    next({ op: "search", notice: "7 Treffer, 0 neu zum Auswählen.", search: searched });
    submit(find<HTMLFormElement>("dialog form"));
    flushSync();
    expect(chips()).toEqual([
      ["Python", false],
      ["Remote", true],
      ["Werkstudent", true],
      ["bis 45 Min.", true],
    ]);
    await until(() => actions.posted.length === 1);
    expect([last().action, last().fields.filters, json(last().fields.hand)]).toEqual([
      "search",
      "q=Python&remote_modes=onsite",
      hand,
    ]);
    await until(() => !document.querySelector(".finder-search[aria-busy='true']"));

    // New words: a new AI search, the hand-set filters go along.
    type(find<HTMLInputElement>(".search-box input"), "Data Science");
    submit(find<HTMLFormElement>(".finder-search"));
    await until(() => actions.posted.length === 2);
    expect([last().action, last().fields.wish, json(last().fields.hand)]).toEqual(["search", "Data Science", hand]);
    await until(() => !document.querySelector(".finder-search[aria-busy='true']"));

    // "Als Agent speichern": the sheet has the words, the AI's filter grey and the hand-set ones ringed.
    button("Als Agent speichern")!.click();
    await until(() => document.querySelector("dialog .sheet-body"));
    const sheet = find("dialog[open]");
    expect(sheet.querySelector("textarea")!.value).toBe("Data Science");
    expect(
      [...sheet.querySelectorAll(".filter-chip")].map((c) => [c.textContent?.trim(), c.classList.contains("hand")]),
    ).toEqual([
      ["Python", false],
      ["Remote", true],
      ["Werkstudent", true],
      ["bis 45 Min.", true],
    ]);
    expect(sheet.textContent).toMatch(/Grau: von der KI erkannt\. Mit Rahmen: von dir gesetzt\./);
    expect(sheet.textContent).toMatch(/Vorschau: aktuell 7 passende Stellen/);
    [...sheet.querySelectorAll<HTMLButtonElement>(".filter-box button")]
      .find((b) => b.textContent?.trim() === "Teilzeit")!
      .click();
    next({ op: "watch", notice: "Suchagent gespeichert." }, { watches: [] });
    submit(sheet.querySelector("form")!);
    await until(() => actions.posted.length === 3);
    const { name, wish, search, min_fit, notify, every_hours } = last().fields;
    expect([last().action, name, wish, search, json(last().fields.hand), min_fit, notify, every_hours]).toEqual([
      "watch",
      "Data Science",
      "Data Science",
      "https://data.example/?q=Python",
      { ...hand, employment_types: ["part_time"] },
      "4",
      "instant",
      "24",
    ]);
    await until(() => document.querySelector(".saved-pill"));
    expect(find(".saved-pill").textContent).toMatch(/Als Agent gespeichert/);
    expect(find(".agents").textContent).toMatch(/Suchagent gespeichert\./);

    // Dropping a hand-set chip searches again without it.
    next({ op: "search", notice: "", search: searched });
    all<HTMLButtonElement>(".chips .filter-chip")
      .find((c) => c.textContent?.trim() === "Werkstudent")!
      .click();
    await until(() => actions.posted.length === 4);
    expect([last().action, last().fields.filters, json(last().fields.hand)]).toEqual([
      "search",
      "q=Python",
      { remote_modes: ["remote"], commute: "45" },
    ]);
  });

  it("asks the AI's question: Ja rebuilds the search with the answer, Nein just closes it", async () => {
    mount({});
    type(find<HTMLInputElement>(".search-box input"), "Data Science");
    const asked = { ...SEARCH, question: "Sollen auch Promotionsstellen dabei sein?" };
    next({ op: "search", search: asked }, { suggestions: [job(1)] });
    submit(find<HTMLFormElement>(".finder-search"));
    await until(() => document.querySelector(".ask"));
    expect(find(".ask").textContent).toMatch(/Sollen auch Promotionsstellen dabei sein\?/);
    next({ op: "refine", search: SEARCH });
    button("Ja, zeigen")!.click();
    await until(() => !document.querySelector(".ask") && actions.posted.length === 2);
    expect([last().action, last().fields.wish, json(last().fields.refinements), json(last().fields.hand)]).toEqual([
      "refine",
      "Data Science",
      ["Sollen auch Promotionsstellen dabei sein? Ja."],
      {},
    ]);
    await until(() => !document.querySelector(".finder-search[aria-busy='true']"));
    next({ op: "search", search: asked });
    submit(find<HTMLFormElement>(".finder-search"));
    await until(() => document.querySelector(".ask"));
    button("Nein")!.click();
    flushSync();
    expect(document.querySelector(".ask")).toBeNull();
    expect(actions.posted).toHaveLength(3);
  });

  it("shows a refused search's message on the search", async () => {
    mount({});
    actions.respond = () => ({
      type: "failure",
      status: 400,
      data: { errors: { wish: ["Die Suche hat gerade nicht geklappt."] } },
    });
    submit(find<HTMLFormElement>(".finder-search"));
    await until(() => document.querySelector(".status-message, [role=alert], .error"));
    expect(document.body.textContent).toMatch(/Die Suche hat gerade nicht geklappt\./);
  });
});

const WATCH: Watch = {
  id: 4,
  agent: 7,
  name: "Python Berlin",
  everyHours: 24,
  brief: "Python, gern remote",
  since: new Date("2026-10-12T08:00:00Z"),
  lastRun: null,
  failed: false,
  paused: false,
  found: 41,
  kept: 9,
  open: 3,
  filters: [
    { key: "q", label: "Suchtext", value: "Python", hand: false },
    { key: "location", label: "Ort", value: "Berlin", hand: false },
    { key: "remote_modes", label: "Arbeitsort", value: "Remote", hand: true },
  ],
  hand: { remote_modes: ["remote"] },
  url: "https://data.example/?q=Python&location=Berlin&remote_modes=remote",
  minFit: 5,
  notify: "daily",
};

describe("search agents", () => {
  it("show their status, switch, edit in the sheet and delete", async () => {
    const paused: Watch = { ...WATCH, id: null, agent: 8, name: "Remote ML", paused: true, open: 0, found: 0, kept: 0 };
    mount({ watches: [WATCH, paused], agentMail: true });
    button("Python Berlin")!.click();
    flushSync();
    expect(find(".agents .note").textContent).toMatch(/3 neue Stellen für dich/);
    button("Remote ML")!.click();
    flushSync();
    expect(find(".agents .note").textContent).toMatch(/Pausiert/);

    next(
      { op: "resumeWatch", notice: "Suchagent „Remote ML“ sucht wieder täglich." },
      {
        watches: [WATCH, { ...paused, paused: false, id: 9 }],
      },
    );
    button("Fortsetzen")!.click();
    await until(() => actions.posted.length === 1);
    expect([last().action, last().fields.id, last().fields.agent]).toEqual(["resumeWatch", "", "8"]);
    await until(() => button("Pausieren")?.disabled === false);

    // Edit: its words, the grey and the ringed filters, its counts; drop the place, Hybrid beside Remote.
    button("Python Berlin")!.click();
    flushSync();
    button("Agent bearbeiten")!.click();
    await until(() => document.querySelector("dialog .sheet-body"));
    const sheet = find("dialog[open]");
    expect(sheet.querySelector("h2")!.textContent).toMatch(/Suchagent bearbeiten/);
    expect(sheet.querySelector("textarea")!.value).toBe("Python, gern remote");
    expect(sheet.textContent).toMatch(/Läuft seit 12\.10\.2026\. 41\s+Stellen gefunden, 9 davon gemerkt\./);
    [...sheet.querySelectorAll<HTMLButtonElement>(".filter-chip")]
      .find((c) => c.textContent?.trim() === "Berlin")!
      .click();
    [...sheet.querySelectorAll<HTMLButtonElement>(".filter-box button")]
      .find((b) => b.textContent?.trim() === "Hybrid")!
      .click();
    [...sheet.querySelectorAll<HTMLButtonElement>(".fit-options button")]
      .find((b) => b.textContent === "ab 6/8")!
      .click();
    flushSync();
    next({ op: "editWatch", notice: "Suchagent „Python Berlin“ gespeichert." }, { watches: [WATCH] });
    submit(sheet.querySelector("form")!);
    await until(() => actions.posted.length === 2);
    const { id, agent, search, min_fit, notify, every_hours } = last().fields;
    expect([last().action, id, agent, search, json(last().fields.hand), min_fit, notify, every_hours]).toEqual([
      "editWatch",
      "4",
      "7",
      "https://data.example/?q=Python",
      { remote_modes: ["remote", "hybrid"] },
      "6",
      "daily",
      "24",
    ]);
    await until(() => /gespeichert/.test(find(".agents").textContent ?? ""));

    // Löschen asks first.
    await new Promise((resolve) => setTimeout(resolve, 20));
    button("Agent bearbeiten")!.click();
    await until(() => document.querySelector("dialog .sheet-delete"));
    next({ op: "unwatch", notice: "Suchagent gelöscht." }, { watches: [] });
    find<HTMLButtonElement>("dialog[open] .sheet-delete").click();
    await until(() => !button("Python Berlin"));
    expect([last().action, last().fields.id]).toEqual(["unwatch", "4"]);
  });

  it("start a new one from its words when there is no search", async () => {
    mount({ watches: [] });
    expect(button("Als Agent speichern")).toBeUndefined();
    button("Neuen Suchagenten anlegen")!.click();
    await until(() => document.querySelector("dialog .sheet-body"));
    const sheet = find("dialog[open]");
    expect(sheet.textContent).toMatch(/Keine Filter\. Der Agent sucht nur nach deinem Text\./);
    expect(sheet.textContent).not.toContain("Benachrichtigen");
    const save = [...sheet.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Agent starten",
    )!;
    expect(save.disabled).toBe(true);
    type(sheet.querySelector("textarea")!, "Werkstudent Data Science in Tübingen");
    expect(save.disabled).toBe(false);
    next({ op: "watch", notice: "ok" }, { watches: [WATCH] });
    submit(sheet.querySelector("form")!);
    await until(() => actions.posted.length === 1);
    expect([last().action, last().fields.search, last().fields.wish, last().fields.notify]).toEqual([
      "watch",
      "",
      "Werkstudent Data Science in Tübingen",
      "app",
    ]);
  });

  it("say why the last search failed and what happens next", () => {
    const lastRun = new Date(Date.now() - 3_600_000);
    const failed: Watch = { ...WATCH, failed: true, lastRun };
    const old: Watch = { ...failed, id: 5, agent: 8, name: "Alt", lastRun: new Date("2026-10-12T08:00:00Z") };
    mount({ watches: [failed, old, { ...failed, id: 6, agent: 9, name: "Abgelehnt", refused: true }] });
    const note = (name: string) => {
      button(name)!.click();
      flushSync();
      return find(".agents .note").textContent;
    };
    const next = formatDateTime(new Date(lastRun.getTime() + 24 * 3_600_000));
    expect(note("Python Berlin")).toContain(`Störung bei uns nicht geklappt. Der Agent versucht es am ${next} von`);
    expect(note("Alt")).toMatch(/Die Suche am 12\.10\.2026, 10:00 .* versucht es in Kürze von selbst/);
    expect(note("Abgelehnt")).toMatch(/nimmt die Filter nicht an\. Bitte bearbeite den Agenten/);
  });

  it("say so when the job agent is unreachable, with nothing to create", () => {
    mount({ suggestions: [job(1)], lastSearch: SEARCH });
    expect(find(".agents").textContent).toMatch(/nicht erreichbar/);
    expect(button("Neuen Suchagenten anlegen")).toBeUndefined();
    expect(button("Als Agent speichern")).toBeUndefined();
    expect(find(".monogram").textContent).toBe("AC");
  });
});

describe("the card", () => {
  it("shows the fit from the profile and when the ad went online, the summary on click", async () => {
    mount({
      suggestions: [
        job(1, {
          check: { have: ["Python", "Git", "SQL"], missing: ["Docker"], wishes: [], excluded: [], source: "snippet" },
          postedAt: new Date("2026-11-20T08:00:00Z"),
          fit: "Python und Werkstudent, wie gewünscht.",
        }),
        job(2),
      ],
    });
    expect(find(".fit summary").textContent).toMatch(/3\/4\s*Passt gut zu dir\s*Fehlt: Docker/);
    expect(find(".fit").textContent).toMatch(/3 von 4 Skills aus deinem Profil \(aus der Kurzbeschreibung\)/);
    // No AI in the skill check: no KI pill there.
    expect(find(".fit").querySelector(".ai-tag")).toBeNull();
    expect(find(".fit-rows .missing").textContent).toMatch(/fehlt: Docker/);
    expect(find(".pills time").textContent).toBe("vor 2 Wochen");
    expect(find("article").textContent).toMatch(/Warum vorgeschlagen\s*.*Python und Werkstudent, wie gewünscht\./s);
    expect(find("article").textContent).toMatch(/Auf einen Blick.*Lädt die Anzeige und fasst sie mit KI zusammen/s);

    // Auf einen Blick (KI): only on click. The worker is on it (the reload shows the run), then the live update
    // brings the summary.
    next({ op: "glance" }, { suggestions: [job(1, { glancePending: true }), job(2)] });
    button("Anzeige zusammenfassen")!.click();
    await until(() => props.finder.suggestions[0]!.glancePending);
    flushSync();
    expect(button("Anzeige zusammenfassen")!.getAttribute("aria-busy")).toBe("true");
    expect([last().action, last().fields.id]).toEqual(["glance", "1"]);
    expect(button("Anzeige zusammenfassen")!.disabled).toBe(true);
    props.finder = {
      ...props.finder,
      suggestions: [job(1, { glance: { role: "Du baust Modelle.", points: ["Python"] } }), job(2)],
    };
    await until(() => /Du baust Modelle\./.test(find("article").textContent ?? ""));
    expect(find("article").textContent).toMatch(/Auf einen Blick.*Du baust Modelle\.\s*Python/s);
    expect(button("Anzeige zusammenfassen")).toBeUndefined();
  });

  it("shows a failed summary on the card and offers the button again", () => {
    mount({ suggestions: [job(1, { glanceError: "Die Anzeige ließ sich nicht laden: HTTP 500" })] });
    expect(find("article [role=alert]").textContent).toMatch(/Die Anzeige ließ sich nicht laden: HTTP 500/);
    expect(button("Anzeige zusammenfassen")!.disabled).toBe(false);
  });

  it("an ad found offline leaves; the next one shows and the page says why", async () => {
    mount({ suggestions: [job(1), job(2)] });
    row("Job 2").click();
    await until(() => title() === "Job 2");
    next({ op: "glance" }, { suggestions: [job(1), job(2, { glancePending: true })] });
    button("Anzeige zusammenfassen")!.click();
    await until(() => props.finder.suggestions[1]?.glancePending);
    props.finder = { ...props.finder, suggestions: [job(1)] };
    await until(() => title() === "Job 1");
    expect(rows()).toEqual(["Job 1"]);
    expect(document.body.textContent).toContain("Die Anzeige ist nicht mehr online – aus deinen Vorschlägen entfernt.");
  });

  it("says so too when the worker removed the ad before the click's own reload", async () => {
    mount({ suggestions: [job(1), job(2)] });
    next({ op: "glance" }, { suggestions: [job(2)] });
    button("Anzeige zusammenfassen")!.click();
    await until(() => title() === "Job 2");
    await until(() => document.body.textContent?.includes("Die Anzeige ist nicht mehr online"));
  });

  it("asks for the commute once when an estimate is possible", async () => {
    actions.respond = (post) =>
      post.action === "commute"
        ? { type: "success", data: { commute: { id: Number(post.fields.id), minutes: 34, checked: true } } }
        : { type: "success", data: {} };
    mount({ suggestions: [job(1), job(2, { commute: 12, commuteChecked: true })], commuteHome: "Tübingen" });
    await until(() => /34 Min\. Auto/.test(find(".pills").textContent ?? ""));
    expect(find(".pills [title]").getAttribute("title")).toBe("Schätzung ab Tübingen, ohne Verkehr");
    expect(actions.posted.map((p) => [p.action, p.fields.id])).toEqual([["commute", "1"]]);
    // A current estimate is not asked for again.
    row("Job 2").click();
    await until(() => title() === "Job 2");
    expect(find(".pills").textContent).toMatch(/12 Min\. Auto/);
    expect(actions.posted).toHaveLength(1);
  });

  it("asks for no commute when none can be estimated; a worker's estimate arrives with the reload", async () => {
    mount({ suggestions: [job(1)] });
    flushSync();
    expect(actions.posted).toEqual([]);
    expect(find(".pills").textContent).not.toMatch(/Auto/);
    props.finder = {
      ...props.finder,
      commuteHome: "zu Hause",
      suggestions: [job(1, { commute: 7, commuteChecked: true })],
    };
    await until(() => /7 Min\. Auto/.test(find(".pills").textContent ?? ""));
    expect(actions.posted).toEqual([]);
  });

  it("loads the rest of the last search on request once all is seen", async () => {
    mount({ lastSearch: { ...SEARCH, matches: 40, offset: 25 } });
    expect(find(".all-seen").textContent).toMatch(/Gerade keine Vorschläge/);
    next({ op: "more", notice: "1 weitere zum Auswählen.", offset: 40, matches: 40 }, { suggestions: [job(5)] });
    button("15 weitere laden")!.click();
    await until(() => title() === "Job 5");
    expect([last().action, json(last().fields.query), last().fields.offset]).toEqual(["more", SEARCH.query, "25"]);
  });

  it("restores dismissed ones from the archive and resets them", async () => {
    mount({ dismissed: [job(1, { reason: "Zu weit weg" })], dismissedCount: 1 });
    button("Verworfene ansehen (1)")!.click();
    await until(() => document.querySelector("#verworfen details"));
    expect(find("#verworfen").textContent).toMatch(/ACME.*Job 1, Grund: Zu weit weg/s);
    next(
      { op: "restore", notice: "Wieder zum Auswählen." },
      { suggestions: [job(1)], dismissed: [], dismissedCount: 0 },
    );
    button("Zurückholen: ACME")!.click();
    await until(() => title() === "Job 1");
    expect([last().action, last().fields.id]).toEqual(["restore", "1"]);
  });
});

it("runs a search sent back from the job database's website, all set by hand, once", async () => {
  next({ op: "search", search: { ...SEARCH, hand: { q: "Python" } } });
  mount({}, "q=Python&remote_modes=remote&remote_modes=hybrid");
  await until(() => actions.posted.length === 1);
  expect([last().action, last().fields.filters, json(last().fields.hand)]).toEqual([
    "search",
    "",
    { q: ["Python"], remote_modes: ["remote", "hybrid"] },
  ]);
  expect(replaced).toEqual(["/"]);
});
