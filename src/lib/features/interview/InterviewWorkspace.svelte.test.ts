// The Gespräch tab and the job page's "Als
// Nächstes" at the Gespräch step. The form actions are faked
// (notes/fake-actions.ts); a successful write "reloads" by replacing the props, as the job page's load would.
import { flushSync } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Passung } from "#lib/server/features/analysis/passung.ts";
import type { InterviewItem, InterviewRound, InterviewView } from "#lib/server/features/interview/queries.ts";
import type { PageContact } from "#lib/server/features/jobs/page.ts";
import type { JobNote } from "#lib/server/features/notes/queries.ts";
import type { NextActions as NextData } from "#lib/server/features/planner/rules.ts";
import { all, find, render } from "../../ui/test/render.ts";
import { toasts } from "../../ui/toast.svelte.ts";
import { FakeActions, leaving, submit, type, until } from "../notes/fake-actions.ts";
import NextActions from "../planner/NextActions.svelte";
import InterviewWorkspace from "./InterviewWorkspace.svelte";
import { nextInterview } from "./rounds.ts";

const actions = new FakeActions();
vi.mock("$app/forms", () => ({ deserialize: (text: string) => JSON.parse(text) }));
vi.mock("$app/navigation", () => ({
  invalidateAll: async () => actions.refresh(),
  goto: async () => {},
}));

const round = (fields: Partial<InterviewRound> = {}): InterviewRound => ({
  id: 7,
  name: "Erstgespräch",
  date: null,
  start: null,
  end: null,
  completed: false,
  mode: "video",
  location: "",
  contactId: null,
  rating: null,
  reflection: "",
  thanksAdded: false,
  ...fields,
});
const item = (fields: Partial<InterviewItem> & Pick<InterviewItem, "id" | "kind" | "prompt">): InterviewItem => ({
  round: 7,
  tip: "",
  answer: "",
  prepared: false,
  selected: true,
  source: "user",
  requirement: "",
  ...fields,
});
const interview = (fields: Partial<InterviewView> = {}): InterviewView => ({
  rounds: [round()],
  items: [
    item({
      id: 1,
      kind: "question",
      prompt: "Tell us about yourself",
      answer: "Saved answer",
      prepared: true,
      source: "ai",
      requirement: "Python",
    }),
    item({ id: 9, kind: "question", prompt: "Ohne Beleg?" }),
    item({ id: 2, kind: "ask", prompt: "How big is the team?" }),
    item({ id: 3, kind: "question", prompt: "Suggested question", selected: false, source: "ai" }),
    item({ id: 4, kind: "ask", prompt: "Other round", round: 8 }),
  ],
  canAi: true,
  prep: { pending: false, error: "" },
  now: { day: "2026-12-09", time: "09:00" },
  ...fields,
});
const notes: JobNote[] = [
  { id: 5, text: "Talk note", createdAt: new Date("2026-12-01T10:00:00Z"), pinned: false, isInterview: true },
  { id: 6, text: "Plain note", createdAt: new Date("2026-12-01T10:00:00Z"), pinned: false, isInterview: false },
];
const contacts: PageContact[] = [{ id: 11, salutation: "", name: "Ada", role: "Lead", email: "", phone: "" }];
const passung = {
  groups: [
    {
      label: "Technologien",
      inline: false,
      skills: [
        {
          name: "Python",
          have: true,
          partial: false,
          optional: false,
          matched: ["Python"],
          ai: { evidence: "5 Jahre Python" },
          source: { kind: "cv", title: "Lebenslauf" },
        },
      ],
    },
  ],
  fit: { missing: ["Kubernetes"] },
} as unknown as Passung;

let props: {
  jobId: number;
  company: string;
  title: string;
  role: string;
  interview: InterviewView;
  contacts: PageContact[];
  notes: JobNote[];
  passung: Passung;
};

beforeEach(() => {
  actions.posted = [];
  actions.respond = () => ({ type: "success", data: {} });
  actions.refresh = () => {};
  vi.stubGlobal("fetch", actions.fetch);
  window.confirm = () => true;
});
afterEach(() => vi.unstubAllGlobals());

function setup(data: InterviewView = interview()) {
  const state = $state({
    jobId: 42,
    company: "Acme",
    title: "Engineer",
    role: "Engineer at Acme.",
    interview: data,
    contacts,
    notes,
    passung,
  });
  props = state;
  return render(InterviewWorkspace, props);
}

const text = (selector: string) => find(selector).textContent ?? "";
const click = (element: Element) => {
  (element as HTMLElement).click();
  flushSync();
};
const button = (root: ParentNode, label: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent?.trim() === label)!;
const last = () => actions.posted.at(-1)!;

describe("InterviewWorkspace", () => {
  it("shows the cards of the round: Termin, Spickzettel, questions and the talk's notes", () => {
    setup();
    expect(all(".iw-round").map((node) => node.textContent?.trim())).toEqual(["Erstgespräch", "Weitere Runde"]);
    expect(find(".iw-round").getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector("[role=tab]")).toBeNull();
    expect(document.querySelector("#iw-live-transcript, #iw-salary")).toBeNull();
    expect(text("#iw-termin")).toMatch(/Trag den Termin ein/);
    const brief = text("#spickzettel");
    expect(brief).toMatch(/Die Rolle: Engineer at Acme\./);
    expect(brief).toMatch(/Deine stärksten Belege: Python \(„5 Jahre Python“\)\./);
    expect(brief).toMatch(/Offene Lücke: Kubernetes\. Ehrlich ansprechen/);
    expect(document.querySelector("#spickzettel .ai-tag")).not.toBeNull();
    expect(text("#interview")).toMatch(/1 von 2 vorbereitet\. Mit Belegen aus deinem Profil\./);
    expect(text("#interview-item-1")).toMatch(/Vorbereitet/);
    expect(text("#interview-item-1 .iw-hint")).toMatch(/Beleg aus deinem Profil:\s*5 Jahre Python \(Lebenslauf\)/);
    expect(text("#interview-item-9 .iw-hint")).toMatch(/Tipp:\s*Eigene Frage/);
    expect(text("#iw-asks-title")).toBe("Deine Fragen an Acme");
    expect(text("#iw-asks")).toMatch(/1 Frage für das Ende des Gesprächs\./);
    expect(text("#iw-asks")).not.toMatch(/Other round/);
    expect(text("#interview")).toMatch(/Suggested question/);
    expect(all(".iw-note-text").map((node) => node.textContent)).toEqual(["Talk note"]);
    expect(document.querySelector("#iw-rating")).toBeNull();
    expect(find<HTMLTextAreaElement>("#interview-answer-1").value).toBe("Saved answer");
  });

  it("without a role summary the Spickzettel names the job; without evidence it says so", () => {
    setup();
    props.role = "";
    props.passung = { groups: [], fit: null } as unknown as Passung;
    flushSync();
    expect(text("#spickzettel")).toMatch(/Die Rolle: Engineer bei Acme\./);
    expect(text("#spickzettel")).toMatch(/noch keine Anforderung\s+mit deinem Profil abgedeckt/);
    expect(text("#spickzettel")).not.toMatch(/Offene Lücke/);
  });

  it("marks prepared, takes a suggestion, adds questions and notes", async () => {
    setup();
    click(find("#interview-item-9 .btn-ink"));
    await until(() => actions.posted.length === 1);
    expect(last()).toMatchObject({
      url: "/jobs/42/interview?/itemState",
      fields: { id: "9", flag: "prepared", value: "true" },
    });
    click(find(".iw-sugg"));
    await until(() => actions.posted.length === 2);
    expect(last().fields).toEqual({ id: "3", flag: "selected", value: "true" });
    expect(find(".iw-sugg").getAttribute("aria-label")).toBe("Frage übernehmen: Suggested question");

    const ask = find<HTMLInputElement>("#iw-ask-new");
    type(ask, "Wie geht es weiter?");
    expect(leaving()).toBe(true);
    submit(ask.closest("form")!);
    await until(() => ask.value === "");
    expect(last()).toMatchObject({
      action: "itemCreate",
      fields: { round: "7", kind: "ask", prompt: "Wie geht es weiter?" },
    });
    expect(last().fields.key).toMatch(/^[\da-f-]{36}$/i);

    const note = find<HTMLInputElement>("#iw-note-new");
    type(note, "Bericht lesen");
    submit(note.closest("form")!);
    await until(() => note.value === "");
    expect(last()).toMatchObject({ url: "/jobs/42/interview?/note", fields: { text: "Bericht lesen" } });

    submit(find<HTMLInputElement>("#iw-question-new").closest("form")!);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(actions.posted).toHaveLength(4);
  });

  it("a failed add keeps the draft and says why", async () => {
    setup();
    actions.respond = () => ({ type: "failure", status: 400, data: { errors: { __all__: ["Höchstens 30 Fragen."] } } });
    const field = find<HTMLInputElement>("#iw-question-new");
    type(field, "Noch eine");
    submit(field.closest("form")!);
    await until(() => toasts.items.length === 1);
    expect(field.value).toBe("Noch eine");
    expect(toasts.items[0]).toMatchObject({ text: "Höchstens 30 Fragen.", kind: "error" });
  });

  it("saves answers automatically without reloading the page", async () => {
    setup();
    let reloads = 0;
    actions.refresh = () => (reloads += 1);
    const answer = find<HTMLTextAreaElement>("#interview-answer-1");
    type(answer, "New notes");
    expect(leaving()).toBe(true);
    answer.dispatchEvent(new Event("blur"));
    await until(() => actions.posted.length === 1 && text("#interview-item-1 [role=status]") === "Gespeichert");
    expect(last()).toMatchObject({ action: "answer", fields: { id: "1", answer: "New notes" } });
    expect(reloads).toBe(0);
    expect(leaving()).toBe(false);
  });

  it("the Termin sheet saves the round's appointment", async () => {
    setup();
    click(find("#iw-termin .btn-ink"));
    const sheet = find("dialog.edit-sheet[open]");
    expect(sheet.textContent).toMatch(/Wann ist das Gespräch\?/);
    const save = button(sheet, "Termin speichern");
    expect(save.disabled).toBe(true);
    type(find<HTMLInputElement>("input[type=date]", sheet), "2026-12-12");
    type(find<HTMLInputElement>("input[type=time]", sheet), "10:00");
    click(find(".iw-mode button", sheet));
    expect(sheet.textContent).toMatch(/Adresse/);
    expect(save.disabled).toBe(false);
    click(save);
    await until(() => actions.posted.length === 1);
    expect(last()).toMatchObject({
      action: "roundSave",
      fields: {
        round: "7",
        name: "Erstgespräch",
        date: "2026-12-12",
        start: "10:00",
        end: "",
        mode: "site",
        location: "",
        contact: "",
      },
    });
  });

  it("with a date: the facts, the calendar file; afterwards rating, reflection and Dankesmail", async () => {
    setup(interview({ rounds: [round({ date: "2026-12-08", start: "10:00", contactId: 11, rating: 3 })] }));
    expect(text("#iw-termin")).toMatch(/Vorbei/);
    expect(text("#iw-termin")).toMatch(/Ada, Lead/);
    expect(text("#iw-termin")).toMatch(/Di, 8\. Dezember, 10:00/);
    const calendar = all<HTMLAnchorElement>("#iw-termin a").find((link) => /In Kalender/.test(link.textContent ?? ""));
    expect(calendar?.getAttribute("href")).toBe("/jobs/42/interview/rounds/7.ics");
    expect(document.querySelector("#iw-termin a[target=_blank]")).toBeNull();
    const rate = all<HTMLButtonElement>("#iw-rating .iw-rate button");
    expect(rate.map((node) => node.classList.contains("on"))).toEqual([true, true, true, false, false]);
    click(rate[4]!);
    await until(() => actions.posted.length === 1);
    expect(last()).toMatchObject({ action: "roundSave", fields: { round: "7", rating: "5" } });
    click(button(find("#iw-rating"), "Dankesmail als Aufgabe"));
    await until(() => actions.posted.length === 2);
    expect(last()).toMatchObject({ action: "thanks", fields: { round: "7" } });
    const reflection = find<HTMLTextAreaElement>("#iw-reflection");
    type(reflection, "Mehr Beispiele");
    reflection.dispatchEvent(new Event("blur"));
    await until(() => actions.posted.length === 3);
    expect(last()).toMatchObject({ action: "roundSave", fields: { round: "7", reflection: "Mehr Beispiele" } });
    props.interview = interview({ rounds: [round({ date: "2026-12-08", thanksAdded: true })] });
    flushSync();
    expect(button(find("#iw-rating"), "Dankesmail ist eine Aufgabe").disabled).toBe(true);
  });

  it("before the day a call shows Beitreten, on site Route öffnen", () => {
    setup(interview({ rounds: [round({ date: "2026-12-10", location: "https://teams.example/x" })] }));
    expect(text("#iw-termin")).toMatch(/Morgen/);
    expect(text("#iw-termin")).toMatch(/Video, teams\.example/);
    const join = find<HTMLAnchorElement>("#iw-termin a[target=_blank]");
    expect([join.textContent?.trim(), join.getAttribute("href")]).toEqual(["Beitreten", "https://teams.example/x"]);
    props.interview = interview({ rounds: [round({ date: "2026-12-10", mode: "site", location: "Hauptstr. 1" })] });
    flushSync();
    expect(find("#iw-termin a[target=_blank]").textContent?.trim()).toBe("Route öffnen");
  });

  it("a refused AI request is a notification with Aktualisieren, not a line in the tab", async () => {
    setup();
    actions.respond = () => ({
      type: "failure",
      status: 400,
      data: { errors: { __all__: ["Eine KI-Anfrage läuft bereits."] } },
    });
    click(find("#interview .iw-more"));
    await until(() => toasts.items.length === 1);
    expect(last()).toMatchObject({ action: "prepare", fields: { kind: "question", round: "7" } });
    expect(toasts.items[0]).toMatchObject({ text: "Eine KI-Anfrage läuft bereits.", kind: "error" });
    expect(toasts.items[0]!.action?.label).toBe("Aktualisieren");
    expect(document.querySelector(".interview-workspace [role=alert]")).toBeNull();
  });

  it("a running preparation keeps the button busy; its failure arrives as a notification once", () => {
    setup(interview({ prep: { pending: true, error: "" } }));
    expect(find<HTMLButtonElement>("#interview .iw-more").disabled).toBe(true);
    props.interview = interview({ prep: { pending: false, error: "Die KI-Anfrage ist fehlgeschlagen." } });
    flushSync();
    expect(toasts.items.map((toast) => toast.text)).toEqual(["Die KI-Anfrage ist fehlgeschlagen."]);
    props.interview = interview({ prep: { pending: false, error: "Die KI-Anfrage ist fehlgeschlagen." } });
    flushSync();
    expect(toasts.items).toHaveLength(1);
  });

  it("an old failure from an earlier visit is not shown", () => {
    setup(interview({ prep: { pending: false, error: "Alt" } }));
    expect(toasts.items).toEqual([]);
  });

  it("a round can be deleted", async () => {
    setup();
    click(find("#iw-termin button[aria-label='Erstgespräch löschen']"));
    await until(() => actions.posted.length === 1);
    expect(last()).toMatchObject({ action: "roundDelete", fields: { round: "7" } });
  });

  it("+ Weitere Runde adds a round and shows it", async () => {
    setup();
    actions.respond = () => ({ type: "success", data: { id: 8 } });
    actions.refresh = () =>
      (props.interview = interview({ rounds: [round(), round({ id: 8, name: "Fachgespräch" })] }));
    click(find(".iw-round-add"));
    await until(() => all(".iw-round").length === 3);
    expect(last().action).toBe("roundCreate");
    await until(() => find(".iw-round[aria-pressed=true]").textContent?.trim() === "Fachgespräch");
    expect(text("#iw-asks")).toMatch(/Other round/);
    expect(text("#iw-asks")).not.toMatch(/How big is the team/);
  });

  it("a note opens in a sheet and saves through the Notizen card's action", async () => {
    setup();
    click(find(".iw-note"));
    const sheet = find("dialog.edit-sheet[open]");
    const field = find<HTMLTextAreaElement>("textarea", sheet);
    type(field, "Talk note, geändert");
    click(button(sheet, "Speichern"));
    await until(() => actions.posted.length === 1);
    expect(last()).toMatchObject({ url: "/jobs/42/notes?/edit", fields: { id: "5", text: "Talk note, geändert" } });
  });
});

describe("Als Nächstes at the Gespräch step", () => {
  const next: NextData = { mode: "next", next: null, later: [], total: 0, documentId: null, letter: null };

  it("asks for the date and opens the Termin sheet", () => {
    let opened = 0;
    const data = interview();
    render(NextActions, {
      jobId: 42,
      next,
      today: "2026-12-09",
      interview: nextInterview({ ...data, contacts, commuteMinutes: null }, data.now),
      ondate: () => (opened += 1),
    });
    expect(text("#next-title")).toMatch(/Wann ist das Gespräch\?/);
    click(button(document, "Termin eintragen"));
    expect(opened).toBe(1);
    expect(find<HTMLAnchorElement>(".next-later").getAttribute("href")).toBe("#gespraech");
  });

  it("on the day: Beitreten and the Spickzettel", () => {
    const data = interview({
      rounds: [round({ date: "2026-12-09", start: "10:00", location: "https://teams.example/x" })],
    });
    render(NextActions, {
      jobId: 42,
      next,
      today: "2026-12-09",
      interview: nextInterview({ ...data, contacts, commuteMinutes: null }, data.now),
    });
    expect(text(".next-when")).toBe("Heute, 10:00");
    expect(
      all<HTMLAnchorElement>(".next-acts a").map((link) => [link.textContent?.trim(), link.getAttribute("href")]),
    ).toEqual([
      ["Beitreten", "https://teams.example/x"],
      ["Spickzettel öffnen", "#spickzettel"],
    ]);
  });
});
