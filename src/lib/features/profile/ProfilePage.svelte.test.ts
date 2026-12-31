// The profile page: completeness gaps open the field,
// saves keep other drafts, duplicates merge; the Suchwünsche draft (conflicts, own terms, *_extra); skills with
// group and level; learned exclusions, the match count and "Vorschläge holen"; and the AI runs as tasks.
import { flushSync } from "svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { all, find, render } from "../../ui/test/render.ts";
import { toasts } from "../../ui/toast.svelte.ts";
import type { ProfilePage as Page, SearchWishes } from "../../server/features/profile/queries.ts";
import { input, settle, submit } from "../jobs/fake-actions.ts";
import ProfilePage from "./ProfilePage.svelte";

const navigation = vi.hoisted(() => ({
  invalidateAll: vi.fn(async () => {}),
  invalidate: vi.fn(async () => {}),
  goto: vi.fn(async () => {}),
  replaceState: vi.fn((url: string) => window.history.replaceState(null, "", url)),
}));
vi.mock("$app/navigation", () => navigation);
vi.mock("$app/forms", () => ({ deserialize: (text: string) => JSON.parse(text) }));

interface Sent {
  action: string;
  data: FormData;
}
type Result = Record<string, unknown>;

let requests: Sent[];
let counts: URL[];
let respond: (sent: Sent) => Result;
let countAnswer: { count: number | null; filters: string };

beforeEach(() => {
  requests = [];
  counts = [];
  respond = () => ({ type: "success", status: 200, data: { notice: "Gespeichert" } });
  countAnswer = { count: null, filters: "" };
  navigation.goto.mockClear();
  window.history.replaceState(null, "", "/profile");
  window.confirm = () => true;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.startsWith("/profile/search-count")) {
      counts.push(new URL(url, "http://localhost"));
      return Response.json(countAnswer);
    }
    const sent = { action: url.split("?/")[1] ?? "", data: init!.body as FormData };
    requests.push(sent);
    return new Response(JSON.stringify(respond(sent)));
  });
});

const run = { status: "idle", message: "", at: "" } as const;

function search(overrides: Partial<SearchWishes> = {}): SearchWishes {
  return {
    wantedJobTypes: { options: ["Festanstellung", "Praktikum"], selected: ["Praktikum"] },
    wantedFields: { options: ["Forschung", "Design"], selected: ["Forschung"] },
    excludedKeywords: ["Praktikum"],
    learned: { terms: [], from: 0, dismissed: 0, canLearn: false, run },
    searchNotes: "",
    maxCommuteMinutes: null,
    commuteMode: "",
    workModePreference: "",
    searchRadiusKm: null,
    home: "72070 Tübingen",
    city: "Tübingen",
    conflicts: ["Praktikum"],
    ...overrides,
  };
}

function data(overrides: Partial<Page> = {}): Page {
  const skills = overrides.skills ?? ["Python", "python (familiar)"];
  return {
    details: {
      firstName: "Ada",
      lastName: "",
      email: "",
      phone: "",
      website: "",
      street: "",
      postalCode: "",
      city: "",
      country: "",
    },
    loginEmail: "ada@example.org",
    skills,
    skillGroups: skills.length ? [{ key: "weitere", items: skills.map((name) => ({ name, level: "" })) }] : [],
    duplicates: [["Python", "python (familiar)"]],
    askedSkills: [],
    completeness: { percent: 80, gaps: [{ key: "address" }] },
    experience: [
      { id: 1, title: "Engineer", company: "Acme", location: "", start: "2024-02", end: "", description: "" },
    ],
    education: [],
    editing: { experience: null, education: null },
    cv: { name: "", updated: "", read: null },
    search: search(),
    suggestions: [{ term: "ML", near: ["Python"], reason: "", examples: [], count: 2 }],
    savedJobCount: 2,
    discover: run,
    canUseAi: true,
    activeTab: "applicant",
    ...overrides,
  };
}

let props: { profile: Page };

function mount(profile: Page) {
  const state = $state({ profile });
  props = state;
  render(ProfilePage, props);
}

/** The page's load ran again with `profile`. */
function reload(profile: Page) {
  props.profile = profile;
  flushSync();
}

const fields = (sent: Sent) => Object.fromEntries([...sent.data].map(([name, value]) => [name, String(value)]));
const button = (text: string, root: ParentNode = document) =>
  all<HTMLButtonElement>("button", root).find((b) => b.textContent!.trim() === text)!;

function leave() {
  const departure = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(departure);
  return departure.defaultPrevented;
}

describe("Profil", () => {
  it("opens the field of a gap, keeps the details draft through other saves, merges duplicates", async () => {
    mount(data());
    expect(requests).toEqual([]);
    expect(find(".completeness").textContent).toMatch(/Profil fast fertig/);
    expect(find(".completeness").textContent).toMatch(/80%/);
    expect(find(".profile-head h1").textContent).toBe("Ada");
    expect(find(".avatar").textContent).toBe("A");
    expect(all("#profile-panel-applicant h2").map((h) => h.textContent!.trim())).toEqual([
      "Erfahrung",
      "Ausbildung",
      "Skills und Sprachen",
      "Profil fast fertig",
      "Lebenslauf",
      "Persönliche Angaben",
    ]);
    expect(find("#profile-panel-applicant").textContent).not.toContain("·");
    expect(find("[role=progressbar]").getAttribute("aria-valuenow")).toBe("80");

    find<HTMLButtonElement>('.gaps button[aria-label="Ergänzen: Adresse fehlt"]').click();
    await settle();
    input("#profile-details-first_name", "Unsaved name");
    const name = find<HTMLInputElement>("#profile-details-first_name");

    input('input[aria-label="Skills hinzufügen"]', "Rust");
    submit(".skill-add");
    await settle();
    expect(requests.map((r) => [r.action, fields(r)])).toEqual([["skillsAdd", { skills: "Rust" }]]);
    expect(find<HTMLInputElement>('input[aria-label="Skills hinzufügen"]').value).toBe("");
    reload(data({ skills: ["Python", "python (familiar)", "Rust"] }));
    expect(all(".skills li")).toHaveLength(3);
    expect(find("#profile-details-first_name")).toBe(name);
    expect(name.value).toBe("Unsaved name");

    expect(find(".duplicate").textContent).toMatch(/„Python“ und „python \(familiar\)“ sind doppelt/);
    respond = () => ({ type: "success", status: 200, data: { notice: "Zusammengeführt" } });
    find<HTMLButtonElement>(".duplicate button").click();
    await settle();
    expect(fields(requests.at(-1)!)).toEqual({ skill: "Python" });
    expect(requests.at(-1)!.action).toBe("skillsMerge");
    expect(toasts.items.at(-1)!.text).toBe("Zusammengeführt");
    reload(data({ skills: ["python (familiar)", "Rust"], duplicates: [] }));
    expect(document.querySelector(".duplicate")).toBeNull();

    respond = () => ({ type: "failure", status: 400, data: { errors: { first_name: ["Invalid name"] } } });
    submit(name.closest("form")!);
    await settle();
    expect(find("#details-sheet").textContent).toContain("Invalid name");
    expect(name.value).toBe("Unsaved name");
    expect(leave()).toBe(true);
  });

  it("groups skills with levels; the menu saves group and level; an often asked skill joins the profile", async () => {
    mount(
      data({
        skills: ["Python", "Englisch"],
        duplicates: [],
        skillGroups: [
          { key: "programmierung", items: [{ name: "Python", level: "gut" }] },
          { key: "sprachen", items: [{ name: "Englisch", level: "" }] },
        ],
        askedSkills: [{ name: "SQL", count: 18 }],
      }),
    );
    expect(all("#skills .row-label").map((label) => label.textContent!.trim())).toEqual([
      "Programmierung",
      "Sprachen",
      "Oft gefragt, im Profil nicht belegt",
    ]);
    expect(find(".skill-chip").textContent).toMatch(/^Python\s*Gut$/);
    const english = all(".skill-menu").find((menu) => menu.textContent!.includes("Englisch"))!;
    english.querySelector("summary")!.click();
    flushSync();
    expect(all(".menu-item", english).some((b) => b.textContent!.includes("Muttersprache"))).toBe(true);
    all<HTMLButtonElement>(".menu-item", english)
      .find((b) => b.textContent!.includes("C1"))!
      .click();
    await settle();
    expect([requests[0]!.action, fields(requests[0]!)]).toEqual([
      "skillMeta",
      { skill: "Englisch", group: "sprachen", level: "c1" },
    ]);
    find<HTMLButtonElement>(".ask").click();
    await settle();
    expect(requests).toHaveLength(1);
    expect(find(".asked .callout").textContent).toContain("Hast du Erfahrung mit SQL?");
    find<HTMLButtonElement>(".asked .callout button").click();
    flushSync();
    const select = find<HTMLSelectElement>(".asked select");
    select.selectedIndex = 1;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    find<HTMLButtonElement>(".asked .callout button").click();
    await settle();
    expect([requests[1]!.action, fields(requests[1]!)]).toEqual(["skillFromJobs", { name: "SQL", experienceId: "1" }]);
  });

  it("opens the entry of ?edit= and saves it with its id", async () => {
    mount(data({ editing: { experience: 1, education: null } }));
    await settle();
    expect(find<HTMLInputElement>("#experience-1-title").value).toBe("Engineer");
    input("#experience-1-end", "2025-01");
    submit("#experience-1-sheet");
    await settle();
    expect([requests[0]!.action, fields(requests[0]!)]).toEqual([
      "experience",
      {
        title: "Engineer",
        company: "Acme",
        start: "2024-02",
        end: "2025-01",
        location: "",
        description: "",
        id: "1",
      },
    ]);
    expect(document.querySelector("#experience-1-sheet")).toBeNull();
  });
});

describe("Suchwünsche", () => {
  it("resolves conflicts locally, sends own terms as *_extra and keeps the draft through other saves", async () => {
    mount(data({ activeTab: "preferences" }));
    expect(find("#profile-panel-applicant").hidden).toBe(true);
    expect(find(".subnav").textContent).not.toMatch(/Konflikt/);
    expect(find("[role=alert]").textContent).toMatch(/Praktikum ist gleichzeitig gesucht und ausgeschlossen/);
    button("Suchen", find("[role=alert]")).click();
    flushSync();
    expect(document.querySelector("[role=alert]")).toBeNull();

    input('input[placeholder="+ eigener Begriff"]', "Neuroinformatik");
    find('input[placeholder="+ eigener Begriff"]').dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    flushSync();
    const wish = () => all(".wish").find((b) => b.textContent!.includes("Neuroinformatik"));
    expect(wish()!.getAttribute("aria-pressed")).toBe("true");

    find<HTMLButtonElement>('button[aria-label="ML ausblenden"]').click();
    await settle();
    expect([requests[0]!.action, fields(requests[0]!)]).toEqual(["suggestionDismiss", { term: "ML" }]);
    reload(data({ activeTab: "preferences", suggestions: [] }));
    expect(document.querySelector('button[aria-label="ML ausblenden"]')).toBeNull();
    expect(wish()).toBeDefined();

    find<HTMLAnchorElement>('.subnav a[href="/profile"]').click();
    flushSync();
    expect(window.location.search).toBe("");
    find<HTMLAnchorElement>('.subnav a[href="/profile?bereich=suche"]').click();
    flushSync();
    expect(window.location.search).toBe("?bereich=suche");
    expect(wish()).toBeDefined();
    expect(leave()).toBe(true);

    submit("form.wishes");
    await settle();
    const sent = requests.at(-1)!;
    expect(sent.action).toBe("preferences");
    expect(sent.data.getAll("wanted_job_types")).toEqual(["Praktikum"]);
    expect(sent.data.getAll("wanted_fields")).toEqual(["Forschung"]);
    expect(sent.data.get("wanted_fields_extra")).toBe("Neuroinformatik");
    expect(sent.data.getAll("excluded_keywords")).toEqual([]);
    expect(sent.data.get("max_commute_minutes")).toBe("");
    reload(
      data({
        activeTab: "preferences",
        suggestions: [],
        search: search({
          wantedFields: {
            options: ["Forschung", "Design", "Neuroinformatik"],
            selected: ["Forschung", "Neuroinformatik"],
          },
          excludedKeywords: [],
          conflicts: [],
        }),
      }),
    );
    expect(leave()).toBe(false);
  });

  it("shows learned exclusions, counts the draft and fetches suggestions", async () => {
    countAnswer = { count: 140, filters: "q=Forschung" };
    const learnedSearch = search({
      excludedKeywords: [],
      conflicts: [],
      learned: { terms: ["Arzt"], from: 59, dismissed: 61, canLearn: true, run },
    });
    mount(data({ activeTab: "preferences", search: learnedSearch }));
    const exclude = find("#wish-exclude").closest("section")!;
    expect(exclude.textContent).toMatch(/Gelernt aus 59 verworfenen Stellen/);
    expect(exclude.querySelector(".sub-head .ai-tag")).not.toBeNull();
    const chip = find('button[aria-label="Arzt nicht mehr ausschließen"]');
    expect(chip.textContent).not.toMatch(/KI/);
    await new Promise((resolve) => setTimeout(resolve, 600));
    await settle();
    expect(find(".preview").textContent).toMatch(/ca\. 140\s*passende Stellen/);
    expect(find("form.wishes").textContent).not.toContain("·");
    expect(counts[0]!.searchParams.getAll("excluded")).toEqual(["Arzt"]);
    expect(counts[0]!.searchParams.getAll("fields")).toEqual(["Forschung"]);

    chip.click();
    await settle();
    expect([requests[0]!.action, fields(requests[0]!)]).toEqual(["learnedRemove", { term: "Arzt" }]);

    respond = () => ({ type: "redirect", status: 303, location: "/entdecken" });
    button("Vorschläge holen", find(".preview")).click();
    await settle();
    expect(requests.at(-1)!.action).toBe("fetchSuggestions");
    expect(navigation.goto).toHaveBeenCalledWith("/entdecken", { invalidateAll: true });
  });

  it("keeps an AI suggestion run busy until it ends, then shows its notice or reason", async () => {
    mount(data({ activeTab: "preferences" }));
    const discover = () => button("Mehr vorschlagen");
    discover().click();
    await settle();
    expect(requests.at(-1)!.action).toBe("discover");
    expect(discover().disabled).toBe(true);
    reload(data({ activeTab: "preferences", discover: { status: "pending", message: "", at: "t1" } }));
    expect(discover().disabled).toBe(true);
    reload(data({ activeTab: "preferences", discover: { status: "done", message: "Gespeichert", at: "t1" } }));
    expect(discover().disabled).toBe(false);
    expect(toasts.items.at(-1)!.text).toBe("Gespeichert");

    discover().click();
    await settle();
    reload(data({ activeTab: "preferences", discover: { status: "failed", message: "Keine KI", at: "t2" } }));
    expect(find("form.wishes").textContent).toContain("Keine KI");
    expect(discover().disabled).toBe(false);
  });
});
