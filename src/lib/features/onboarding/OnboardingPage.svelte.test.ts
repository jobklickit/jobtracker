// The setup page, with form actions instead of the JSON API: what
// each step's form posts, the five progress segments, the live preview, the guard before leaving unsaved input,
// the finish cards, and the CV step following a background read.
import { flushSync } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OnboardingData, ReviewData } from "../../server/features/onboarding/page.ts";
import { toasts } from "../../ui/toast.svelte.ts";
import { all, find, render } from "../../ui/test/render.ts";
import OnboardingPage from "./OnboardingPage.svelte";
import OnboardingReview from "./OnboardingReview.svelte";

const nav = vi.hoisted(() => ({
  goto: [] as string[],
  before: [] as ((navigation: { cancel: () => void; willUnload: boolean }) => void)[],
}));
vi.mock("$app/forms", () => ({ enhance: () => ({ destroy() {} }) }));
vi.mock("$app/navigation", () => ({
  goto: async (url: string) => void nav.goto.push(url),
  invalidateAll: async () => {},
  beforeNavigate: (callback: (typeof nav.before)[number]) => void nav.before.push(callback),
  afterNavigate: () => {},
}));

afterEach(() => {
  nav.goto = [];
  nav.before = [];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function base(overrides: Partial<OnboardingData> = {}): OnboardingData {
  return {
    stage: "question",
    step: 1,
    onboardingStep: 1,
    canUseAi: true,
    preview: {
      name: "",
      headline: "",
      latest: "",
      skills: 0,
      wantedJobTypes: [],
      wantedFields: [],
      excludedKeywords: [],
      city: "Tübingen",
      radius: "",
      percent: 15,
    },
    cv: {
      name: "",
      updated: null,
      url: "/profile/cv",
      help: "PDF, Word oder ODT, höchstens 10 MB.",
      accept: ".pdf",
      ready: false,
      read: null,
    },
    ...overrides,
  };
}

const text = (element: Element | undefined) => element?.textContent?.replace(/\s+/g, " ").trim();
/** What the form posts when `submitter` sends it (the button's name and value come last). */
function posted(formId: string, submitter?: HTMLButtonElement) {
  const data = new FormData(find<HTMLFormElement>(`#${formId}`));
  if (submitter?.name) data.append(submitter.name, submitter.value);
  return data;
}
const button = (label: string) => all<HTMLButtonElement>("button, a").find((each) => text(each) === label);

describe("question steps", () => {
  it("Art der Stelle and Bereiche are one step of five progress segments", () => {
    render(OnboardingPage, {
      data: base({
        step: 2,
        groups: [
          { field: "wanted_job_types", choices: ["Festanstellung", "Praktikum"], selected: [] },
          { field: "wanted_fields", choices: ["Forschung", "Design"], selected: [] },
        ],
      }),
    });
    expect(all(".segs span")).toHaveLength(5);
    expect(text(find(".step-label"))).toBe("Schritt 3 von 5: Was du suchst");
    expect(all("legend").map(text)).toEqual(["Art der Stelle", "Bereiche"]);
    expect(find('.choice:has(input[value="Praktikum"])').title).toBe("Pflicht- oder freiwillig");
    find<HTMLInputElement>('.choice input[value="Praktikum"]').click();
    find<HTMLInputElement>('.choice input[value="Forschung"]').click();
    flushSync();
    const data = posted("onboarding-question", button("Weiter") as HTMLButtonElement);
    expect(data.get("step")).toBe("2");
    expect(data.getAll("wanted_job_types")).toEqual(["Praktikum"]);
    expect(data.getAll("wanted_fields")).toEqual(["Forschung"]);
    expect(data.get("action")).toBe("continue");
    expect(data.has("city")).toBe(false);
    expect(text(find(".ob-side dl div:nth-child(2) dd"))).toBe("Praktikum");
    expect(button("Zurück")?.getAttribute("href")).toBe("/onboarding/cv");
    expect(button("Überspringen")?.getAttribute("value")).toBe("skip");
  });

  it("Wohnort and Umkreis are sent with the exclusions; the preview follows the choices", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    render(OnboardingPage, {
      data: base({
        step: 4,
        groups: [{ field: "excluded_keywords", choices: ["Vertrieb", "Zeitarbeit"], selected: ["Vertrieb"] }],
        place: { city: "Tübingen", radius: "", radii: ["25", "50", "100", "remote"] },
      }),
    });
    expect(text(find(".step-label"))).toBe("Schritt 4 von 5: Ort und Ausschlüsse");
    expect(find("[role=progressbar]").getAttribute("aria-valuetext")).toBe("Schritt 4 von 5: Ort und Ausschlüsse");
    expect(text(find("legend"))).toBe("Ausschlüsse, optional");
    const excluded = () => text(all(".ob-side dd").at(-1));
    expect(excluded()).toBe("Vertrieb");
    find<HTMLInputElement>('.choice input[value="Zeitarbeit"]').click();
    flushSync();
    expect(excluded()).toBe("Vertrieb, Zeitarbeit");
    expect(find(".ob-side [role=progressbar]").getAttribute("aria-valuenow")).toBe("15");
    expect(all(".radius label").map(text)).toEqual(["25 km", "50 km", "100 km", "Remote"]);
    find<HTMLInputElement>('.radius input[value="25"]').click();
    flushSync();
    expect(text(all(".ob-side dd")[3])).toBe("Tübingen, 25 km");
    const data = posted("onboarding-question");
    expect(data.get("city")).toBe("Tübingen");
    expect(data.getAll("radius").at(-1)).toBe("25");
    expect(data.getAll("excluded_keywords")).toEqual(["Vertrieb", "Zeitarbeit"]);
    expect(data.has("search_notes")).toBe(false);
    // A second click on the chosen radius clears it.
    find<HTMLInputElement>('.radius input[value="25"]').click();
    flushSync();
    expect(text(all(".ob-side dd")[3])).toBe("Tübingen");
    expect(button("Einrichtung abschließen")).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled(); // no match count before the finish step
  });

  it("step 1 asks for the first name and shows its message; the preview uses the draft", () => {
    render(OnboardingPage, {
      data: base({ firstName: "" }),
      form: { errors: { first_name: ["Dieses Feld ist zwingend erforderlich."] }, values: { first_name: "" } },
    });
    expect(text(find("h1"))).toBe("Willkommen! Wie dürfen wir dich nennen?");
    expect(text(find(".errorlist"))).toBe("Dieses Feld ist zwingend erforderlich.");
    const input = find<HTMLInputElement>("#onboarding-name-first_name");
    input.value = "Ada";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(text(find(".who strong"))).toBe("Ada");
    expect(button("Überspringen")).toBeUndefined();
    expect(button("Zurück")).toBeUndefined();
    const later = button("Später einrichten") as HTMLButtonElement;
    expect([later.getAttribute("form"), later.value]).toEqual(["onboarding-question", "later"]);
  });

  it("warns before leaving an unsaved question and keeps the draft on cancellation", () => {
    render(OnboardingPage, {
      data: base({ step: 2, groups: [{ field: "wanted_job_types", choices: ["Festanstellung"], selected: [] }] }),
    });
    const cancel = vi.fn();
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    nav.before[0]!({ cancel, willUnload: false });
    expect(confirm).not.toHaveBeenCalled(); // nothing changed yet
    find<HTMLInputElement>('.choice input[value="Festanstellung"]').click();
    flushSync();
    nav.before[0]!({ cancel, willUnload: false });
    expect(confirm).toHaveBeenCalledWith("Ungespeicherte Änderungen verwerfen?");
    expect(cancel).toHaveBeenCalledOnce();
    expect(find<HTMLInputElement>('.choice input[value="Festanstellung"]').checked).toBe(true);
  });
});

describe("CV step", () => {
  const cv = { name: "cv.pdf", updated: new Date(), url: "/profile/cv", help: "", accept: ".pdf", ready: false };

  it("offers upload without AI and says how to get it", () => {
    render(OnboardingPage, { data: base({ stage: "cv", canUseAi: false }) });
    expect([text(find(".drop strong")), text(find(".drop span"))]).toEqual([
      "Datei hierher ziehen oder auswählen",
      "PDF, Word oder ODT, höchstens 10 MB.",
    ]);
    expect(text(find('p[role="status"]'))).toContain("Zum automatischen Einlesen brauchst du KI-Zugang");
    expect(find<HTMLFormElement>("#onboarding-cv-form").enctype).toBe("multipart/form-data");
    expect((button("Weiter") as HTMLButtonElement).value).toBe("skip");
    expect(button("Zurück")?.getAttribute("href")).toBe("/onboarding?step=1");
  });

  it("follows a read in the background: busy while pending, then the review with its notice", async () => {
    let data = $state(
      base({
        stage: "cv",
        cv: { ...cv, read: { state: "pending", mode: "draft", file: "cv/1/cv.pdf", message: "", at: "" } },
      }),
    );
    render(OnboardingPage, {
      get data() {
        return data;
      },
    });
    expect(text(find(".reading"))).toContain("Dein Lebenslauf wird eingelesen.");
    expect(text(find(".file-name .text-meta"))).toBe("Wird eingelesen …");
    expect((button("Einlesen") as HTMLButtonElement).disabled).toBe(true);
    data = base({
      stage: "cv",
      cv: {
        ...cv,
        ready: true,
        read: { state: "done", mode: "draft", file: "cv/1/cv.pdf", message: "Lebenslauf eingelesen.", at: "" },
      },
    });
    flushSync();
    await Promise.resolve();
    expect(nav.goto).toEqual(["/onboarding/review"]);
    expect(toasts.items.map((item) => item.text)).toEqual(["Lebenslauf eingelesen."]);
    expect(button("Erkannte Angaben prüfen")?.getAttribute("value")).toBe("continue_saved");
  });

  it("shows why a read failed and lets the user go on", () => {
    const message = "Lebenslauf gespeichert. Das Einlesen hat gerade nicht geklappt. Du kannst trotzdem fortfahren.";
    render(OnboardingPage, {
      data: base({ stage: "cv", cv: { ...cv, read: { state: "failed", mode: "draft", file: "f", message, at: "" } } }),
    });
    expect(text(find(".status-message"))).toBe(message);
    expect(nav.goto).toEqual([]);
    const read = button("Einlesen") as HTMLButtonElement;
    expect([read.value, read.disabled]).toEqual(["read_saved", false]);
    expect(find("#onboarding-cv-form a").getAttribute("href")).toBe("/profile/cv");
  });
});

describe("finish", () => {
  it("counts the saved wishes' matches; the cards finish towards their page", async () => {
    const fetch = vi.fn(async () => Response.json({ count: 140, filters: "" }));
    vi.stubGlobal("fetch", fetch);
    render(OnboardingPage, { data: base({ stage: "finish", preview: { ...base().preview, name: "Ada" } }) });
    await vi.waitFor(() => expect(text(all(".start")[0])).toContain("ca. 140 passende Stellen warten schon"));
    expect(fetch).toHaveBeenCalledWith("/profile/search-count", expect.anything());
    expect(text(find("h1"))).toBe("Startklar, Ada!");
    expect(text(find(".nav .btn"))).toBe("Zum Start");
    expect(button("Später einrichten")).toBeUndefined();
    const discover = all<HTMLButtonElement>(".start")[0]!;
    expect([discover.getAttribute("form"), discover.name, discover.value]).toEqual([
      "onboarding-finish",
      "next",
      "/entdecken",
    ]);
    expect(posted("onboarding-finish").get("action")).toBe("finish");
    expect(all<HTMLAnchorElement>(".start")[1]!.href).toBe("https://addons.mozilla.org/de/firefox/addon/jobklickit/");
  });
});

describe("review", () => {
  const review: ReviewData = {
    name: { first_name: "Ada", last_name: "" },
    contact: { email: "ada@example.org", phone: "", website: "", street: "", postal_code: "", city: "", country: "" },
    preferences: { skills: "Python", wanted_job_types: "", wanted_fields: "", excluded_keywords: "", search_notes: "" },
    version: "version1",
    experience: [
      {
        entry_id: "4",
        source_key: "",
        title: "Engineer",
        company: "Acme",
        start: "2022-01",
        end: "",
        location: "",
        description: "",
      },
    ],
    education: [],
    summary: { name: "Ada", skills: ["Python"], experience: ["Engineer bei Acme"], education: [] },
  };

  it("sends the owned entry ids and the version; new data doesn't replace what the user is typing", () => {
    let current = $state(review);
    let dirty = $state(false);
    render(OnboardingReview, {
      get review() {
        return current;
      },
      errors: {},
      pending: false,
      get dirty() {
        return dirty;
      },
      submit: () => {},
      changed: () => (dirty = true),
    });
    const data = posted("onboarding-profile-form");
    expect(data.get("experience-INITIAL_FORMS")).toBe("1");
    expect(data.get("experience-TOTAL_FORMS")).toBe("1");
    expect(data.get("experience-0-entry_id")).toBe("4");
    expect(data.get("experience-0-start")).toBe("2022-01");
    expect(data.get("preferences-version")).toBe("version1");
    expect(text(find(".review-entry-period"))).toBe("01/2022 – heute");
    const input = find<HTMLInputElement>("#review-name-first_name");
    input.value = "Unsaved Ada";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    current = { ...review, version: "version2", name: { first_name: "Server", last_name: "" } };
    flushSync();
    expect(find<HTMLInputElement>("#review-name-first_name").value).toBe("Unsaved Ada");
    expect(posted("onboarding-profile-form").get("preferences-version")).toBe("version2");

    // Adding a row and removing the saved one.
    all<HTMLButtonElement>("button")
      .find((each) => text(each) === "Berufserfahrung hinzufügen")!
      .click();
    find<HTMLInputElement>('input[name="experience-0-DELETE"]').click();
    flushSync();
    const after = posted("onboarding-profile-form");
    expect([after.get("experience-TOTAL_FORMS"), after.get("experience-INITIAL_FORMS")]).toEqual(["2", "1"]);
    expect(after.get("experience-0-DELETE")).toBe("on");
    expect(after.get("experience-1-title")).toBe("");
    expect(find(".review-entry").classList.contains("removed")).toBe(true);
  });

  it("shows the messages at their fields and the form-wide ones on top", () => {
    render(OnboardingReview, {
      review,
      errors: { __all__: ["Bitte prüfe die aktualisierten Angaben."], "contact-email": ["Ungültig."] },
      pending: false,
      dirty: false,
      submit: () => {},
      changed: () => {},
    });
    expect(text(find(".review-form > .status-message"))).toBe("Bitte prüfe die aktualisierten Angaben.");
    expect(find<HTMLDetailsElement>(".review-profile-section").open).toBe(true);
    expect(text(find("#review-contact-email").closest(".field")?.querySelector(".errorlist") ?? undefined)).toBe(
      "Ungültig.",
    );
  });
});
