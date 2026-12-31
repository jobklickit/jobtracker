// The document view: autosave that keeps the editor and
// other drafts, serialized saves, a failed save that blocks switching, paid requests retried with their own
// request_id, text typed while the AI runs, versions, the paragraph tools, the Aufbau and the evidence chips, the
// Lebenslauf tab, word targets, the "⋯" and "+ Dokument" menus, same-page ?doc= links, the language's subject, a
// removed contact and the page's data replacing a clean editor only. The documents actions are faked
// (../notes/fake-actions.ts); a reload replaces the props, as the job page's load would.
import { flushSync } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentsData, JobDocument } from "#lib/server/features/documents/queries.ts";
import type { PageContact } from "#lib/server/features/jobs/page.ts";
import { all, find, render } from "../../ui/test/render.ts";
import { toasts } from "../../ui/toast.svelte.ts";
import { FakeActions, leaving, type, until, type Posted } from "../notes/fake-actions.ts";
import Documents from "./Documents.svelte";
import { mentioned, paragraphs, wordTarget } from "./present.ts";

const actions = new FakeActions();
const navigations: string[] = [];
vi.mock("$app/forms", () => ({
  // Dates survive the action's answer (devalue in the app).
  deserialize: (text: string) =>
    JSON.parse(text, (_key, value) =>
      typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(value) ? new Date(value) : value,
    ),
}));
vi.mock("$app/navigation", () => ({
  invalidate: async () => actions.refresh(),
  invalidateAll: async () => actions.refresh(),
  goto: async (url: URL | string) => {
    navigations.push(String(url));
    actions.refresh();
  },
}));

const T0 = new Date("2026-10-31T10:00:00Z");
// Every save and every reload is later than the one before, as on the server.
let clock = 0;
const stamp = () => new Date(T0.getTime() + ++clock * 60_000);

function doc(id: number, text = "Original text", fields: Partial<JobDocument> = {}): JobDocument {
  return {
    id,
    kind: "letter",
    title: "My subject",
    label: "My subject",
    mailSubject: "My subject",
    text,
    language: "",
    contact: null,
    outline: [],
    wordTarget: null,
    updatedAt: T0,
    versions: [],
    ...fields,
  };
}

function data(fields: Partial<DocumentsData> = {}): DocumentsData {
  return {
    documents: [doc(1), doc(2, "Second text", { kind: "text", title: "Mail", label: "Mail", mailSubject: "Mail" })],
    selected: 1,
    cvOpen: false,
    tailoredCv: null,
    evidence: [
      { name: "Python", evidence: "Python", source: "Skills" },
      { name: "Kubernetes Betrieb", evidence: "Kubernetes-Cluster betrieben", source: "Werkstudent, Acme" },
    ],
    sender: { name: "Ada", street: "", postalCode: "", city: "Berlin", email: "", phone: "" },
    writing: { style: "sachlich", notes: "", font: "Liberation Sans" },
    subjects: { "": "Bewerbung als Engineer", de: "Bewerbung als Engineer", en: "Application for Engineer" },
    templates: { "": "Dear team\n\nMy application" },
    formalTemplates: { "": "Dear team\n\n…" },
    starters: [{ key: "followup", subject: "Nachfragen" }],
    savedTemplates: [{ id: 7, name: "Mein Standard", kind: "letter", preview: "Sehr geehrte …" }],
    limits: { text: 10_000, notes: 2_000, documents: 10, templates: 20 },
    defaultWords: 300,
    today: "2026-10-31",
    canGenerate: true,
    cv: {
      cv: {
        name: "Ada",
        headline: "",
        contacts: [],
        summary: "",
        experience: [{ id: 1, title: "Werkstudentin", org: "Acme", when: "2024", description: "", changed: false }],
        education: [],
        skills: ["Python"],
        languages: [],
        changed: [],
      },
      tailored: false,
      changes: [],
      layout: "klassisch",
      length: 1,
      language: "de",
      useUpload: false,
      upload: "",
      updatedAt: null,
    },
    ...fields,
  };
}

const ada: PageContact = {
  id: 5,
  salutation: "Frau",
  name: "Ada",
  role: "Recruiting",
  email: "ada@acme.example",
  phone: "",
};

let props: {
  jobId: number;
  docs: DocumentsData;
  job: { title: string; company: string; location: string };
  contacts: PageContact[];
};

function setup(initial = data(), contacts: PageContact[] = []) {
  window.history.replaceState(null, "", `/jobs/42?doc=${initial.cvOpen ? "cv" : initial.selected}#kommunikation`);
  const state = $state({
    jobId: 42,
    docs: initial,
    job: { title: "Engineer", company: "Acme", location: "Berlin" },
    contacts,
  });
  props = state;
  render(Documents, props);
  const other = document.createElement("textarea");
  other.id = "unrelated-note";
  other.value = "Unsaved note";
  document.body.append(other);
}

/** The page's load after a write: the documents as the server now has them. */
function reload(documents: JobDocument[], fields: Partial<DocumentsData> = {}) {
  actions.refresh = () => {
    props.docs = { ...props.docs, documents, ...fields };
  };
}

const saved = (post: Posted, id = Number(post.fields.id)) => {
  const before = props.docs.documents.find((item) => item.id === id) ?? doc(id);
  return {
    type: "success" as const,
    data: {
      op: "save",
      document: {
        ...before,
        text: post.fields.text ?? before.text,
        outline: post.fields.outline ? post.fields.outline.split(",") : [],
        updatedAt: stamp(),
      },
      full: false,
      notice: "Gespeichert",
    },
  };
};

const button = (label: string) =>
  all<HTMLButtonElement>("button").find((item) => item.textContent?.replace(/\s+/g, " ").trim() === label);
const text = () => find<HTMLTextAreaElement>("#document-text");
const posts = (action: string) => actions.posted.filter((post) => post.action === action);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => {
  clock = 0;
  actions.posted = [];
  actions.respond = (post) => (post.action === "save" ? saved(post) : { type: "success", data: { notice: "OK" } });
  actions.refresh = () => {};
  navigations.length = 0;
  vi.stubGlobal("fetch", actions.fetch);
  window.sessionStorage.clear();
  window.confirm = () => true;
});
afterEach(() => vi.unstubAllGlobals());

describe("present", () => {
  it("splits paragraphs at blank lines, names word targets and the evidence the text lacks", () => {
    expect(paragraphs("Anrede,\n\n  Erster Absatz \n \nZweiter").map((block) => block.text)).toEqual([
      "Anrede,",
      "Erster Absatz",
      "Zweiter",
    ]);
    expect(paragraphs("a\n\nb")[1]).toEqual({ start: 3, end: 4, text: "b" });
    expect(wordTarget(null, "", "letter", 300)).toBe(300);
    expect(wordTarget(null, "Bitte 250 Wörter", "letter", 300)).toBe(250);
    expect(wordTarget(null, "Bitte 5000 Wörter", "text", 300)).toBe(0);
    expect(wordTarget(420, "250 words", "letter", 300)).toBe(420);
    expect(mentioned({ name: "Kenntnisse in Python oder Java" }, "Ich kann python.")).toBe(true);
    expect(mentioned({ name: "Erfahrung sowie Kenntnisse" }, "Erfahrung und Kenntnisse")).toBe(false);
  });
});

describe("the document view", () => {
  it("autosaves after a pause and keeps the editor and other drafts in place", async () => {
    setup();
    const editor = text();
    const other = find<HTMLTextAreaElement>("#unrelated-note");
    expect(actions.posted).toHaveLength(0);
    type(editor, "Updated draft");
    expect(leaving()).toBe(true);
    expect(find(".doc-status").textContent).toMatch(/Nicht gespeichert/);
    await sleep(650);
    await until(() => posts("save").length === 1 && !find(".doc-status").textContent?.includes("Wird"));
    expect(actions.posted[0]!.url).toBe("/jobs/42/documents?/save");
    expect(actions.posted[0]!.fields).toMatchObject({
      id: "1",
      text: "Updated draft",
      title: "My subject",
      language: "",
      contact: "",
      outline: "",
      word_target: "",
      writing_style: "sachlich",
      writing_notes: "",
      letter_font: "Liberation Sans",
    });
    expect(text()).toBe(editor);
    expect(editor.value).toBe("Updated draft");
    expect(find("#unrelated-note")).toBe(other);
    expect(other.value).toBe("Unsaved note");
    expect(find(".doc-status").textContent).toMatch(/Gespeichert, 2 von ca\. 300 Wörtern/);
    expect(leaving()).toBe(false);
  });

  it("typing during a save queues the newest text without overlapping writes", async () => {
    setup();
    let finish!: () => void;
    actions.respond = (post) =>
      posts("save").length === 1 ? new Promise((resolve) => (finish = () => resolve(saved(post)))) : saved(post);
    type(text(), "First");
    button("Speichern")!.click();
    await until(() => finish);
    type(text(), "Newest");
    finish();
    await until(() => posts("save").length === 2 && find(".doc-status").textContent?.startsWith("Gespeichert"));
    expect(posts("save").map((post) => post.fields.text)).toEqual(["First", "Newest"]);
    expect(text().value).toBe("Newest");
  });

  it("a failed save blocks switching documents and keeps the rejected text", async () => {
    setup();
    actions.respond = () => ({ type: "failure", status: 400, data: { errors: { text: ["Try again"] } } });
    type(text(), "Kept draft");
    all<HTMLButtonElement>(".document-tab")[1]!.click();
    await until(() => document.querySelector("[role=alert]"));
    expect(find("[role=alert]").textContent).toContain("Try again");
    expect(text().value).toBe("Kept draft");
    expect(all(".document-tab")[0]!.getAttribute("aria-current")).toBe("page");
    expect(navigations).toHaveLength(0);
  });

  it("a tab saves first, then replaces ?doc= and opens that document", async () => {
    setup();
    type(text(), "Unsaved letter");
    all<HTMLButtonElement>(".document-tab")[1]!.click();
    await until(() => navigations.length === 1);
    expect(posts("save")[0]!.fields.text).toBe("Unsaved letter");
    expect(navigations[0]).toMatch(/\/jobs\/42\?doc=2#kommunikation$/);
    flushSync();
    expect(text().value).toBe("Second text");
    expect(all(".document-tab")[1]!.getAttribute("aria-current")).toBe("page");
    // A free text: no letterhead, no PDF.
    expect(document.querySelector(".paper-sender")).toBeNull();
    expect(button("PDF herunterladen")).toBeUndefined();
  });

  it("a lost creation is retried with its request_id and opens the new document", async () => {
    setup();
    let key = "";
    actions.respond = (post) => {
      if (post.action !== "create") return saved(post);
      if (!key) {
        key = post.fields.request_id!;
        return "network";
      }
      return { type: "success", data: { op: "create", selected: 3, notice: "Dokument erstellt", replayed: true } };
    };
    button("Freier Text")!.click();
    await until(() => document.querySelector("[role=alert]"));
    reload([...props.docs.documents, doc(3, "", { kind: "text", title: "", label: "Freier Text", mailSubject: "" })], {
      selected: 3,
    });
    button("Freier Text")!.click();
    await until(() => all(".document-tab").length === 3);
    await until(() => all(".document-tab")[2]!.getAttribute("aria-current") === "page");
    expect(posts("create")).toHaveLength(2);
    expect(posts("create")[1]!.fields).toEqual({ kind: "text", request_id: key });
    expect(key).toMatch(/^[\da-f-]{36}$/i);
    expect(navigations.at(-1)).toMatch(/\?doc=3#kommunikation$/);
    expect(toasts.items.map((toast) => toast.text)).toContain("Dokument erstellt");
    // Empty: the hint for a free text.
    expect(find(".letter-empty").textContent).toContain("Schreib deinen Text direkt hier.");
  });

  it("text typed while the AI runs is kept and saved after its answer", async () => {
    setup();
    let finish!: () => void;
    actions.respond = (post) => {
      if (post.action !== "rewrite") return saved(post);
      return new Promise((resolve) => {
        finish = () => {
          reload([doc(1, "Generated text", { updatedAt: stamp() }), props.docs.documents[1]!]);
          resolve({ type: "success", data: { op: "rewrite", selected: 1, notice: "KI-Text erstellt." } });
        };
      });
    };
    find<HTMLElement>(".document-more summary").click();
    button("Mit KI umschreiben")!.click();
    await until(() => finish);
    expect(find(".doc-status").textContent).toMatch(/Wird verarbeitet/);
    expect(posts("rewrite")[0]!.fields).toMatchObject({ id: "1", text: "Original text" });
    type(text(), "User kept typing");
    finish();
    await until(() => posts("save").length === 1);
    expect(posts("save")[0]!.fields.text).toBe("User kept typing");
    expect(text().value).toBe("User kept typing");
  });

  it("an AI answer replaces the text when nothing was typed meanwhile", async () => {
    setup();
    actions.respond = () => {
      reload([doc(1, "Generated text", { updatedAt: stamp(), outline: ["anrede"] }), props.docs.documents[1]!]);
      return {
        type: "success",
        data: { op: "rewrite", selected: 1, notice: "KI-Text erstellt. Bitte prüfe die Angaben." },
      };
    };
    find<HTMLElement>(".document-more summary").click();
    button("Mit KI umschreiben")!.click();
    await until(() => text().value === "Generated text");
    expect(all(".outline-item")[0]!.getAttribute("aria-pressed")).toBe("true");
    expect(toasts.items.map((toast) => toast.text)).toContain("KI-Text erstellt. Bitte prüfe die Angaben.");
    await sleep(20);
    expect(posts("save")).toHaveLength(0);
  });

  it("compares an older version without restoring it or changing the draft", () => {
    setup(
      data({
        documents: [
          doc(1, "Draft", {
            versions: [
              { id: 8, text: "Recent", createdAt: stamp() },
              { id: 7, text: "Older", createdAt: stamp() },
            ],
          }),
        ],
      }),
    );
    const select = find<HTMLSelectElement>(".version-comparison select");
    expect(find(".version-comparison del").textContent).toBe("Recent");
    select.selectedIndex = 1;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(find(".version-comparison del").textContent).toBe("Older");
    expect(text().value).toBe("Draft");
    expect(posts("restore")).toHaveLength(0);
  });

  it("restores versions through the action; titles and texts stay text", async () => {
    setup(
      data({
        documents: [
          doc(1, "Current", {
            label: "<img src=x onerror=bad()>",
            versions: [{ id: 7, text: "<script>Version</script>", createdAt: new Date("2026-10-30T10:00:00Z") }],
          }),
        ],
      }),
    );
    find<HTMLElement>(".doc-versions summary").click();
    flushSync();
    expect(find(".doc-versions summary").getAttribute("aria-label")).toMatch(/^Version 2, 31\.10\.2026/);
    expect(find(".doc-version").textContent).toMatch(/Frühere Fassungen bleiben erhalten/);
    expect(document.querySelector(".doc-tabs img, .doc-version script")).toBeNull();
    expect(find(".version-comparison del").textContent).toBe("<script>Version</script>");
    expect(find(".version-comparison ins").textContent).toBe("Current");
    expect(posts("restore")).toHaveLength(0);
    expect(find(".version-preview").textContent).toBe("<script>Version</script>");
    actions.respond = (post) => {
      reload([doc(1, "<script>Version</script>", { updatedAt: stamp() })]);
      return {
        type: "success",
        data: { op: "restore", selected: Number(post.fields.id), notice: "Version wiederhergestellt" },
      };
    };
    find<HTMLButtonElement>(".document-menu-action.version").click();
    await until(() => text().value === "<script>Version</script>");
    expect(posts("restore")[0]!.fields).toMatchObject({ id: "1", version: "7", text: "Current" });
    expect(find<HTMLTextAreaElement>("#unrelated-note").value).toBe("Unsaved note");
  });

  it("a retried paid request repeats its request_id and keeps a newer draft", async () => {
    setup();
    let key = "";
    actions.respond = (post) => {
      if (post.action !== "rewrite") return saved(post);
      if (!key) {
        key = post.fields.request_id!;
        return "network";
      }
      reload([doc(1, "Already generated", { updatedAt: stamp() }), props.docs.documents[1]!]);
      return { type: "success", data: { op: "rewrite", selected: 1, notice: "KI-Text erstellt.", replayed: true } };
    };
    find<HTMLElement>(".document-more summary").click();
    button("Mit KI umschreiben")!.click();
    await until(() => document.querySelector("[role=alert]"));
    expect(find(".doc-retry").textContent).toContain("Eine KI-Anfrage ist nicht fertig geworden.");
    expect(JSON.parse(window.sessionStorage.getItem("document-requests:42")!)["1"].request_id).toBe(key);
    type(text(), "Newer user draft");
    find<HTMLButtonElement>('.doc-retry button[aria-label="KI-Anfrage erneut versuchen"]').click();
    await until(() => posts("rewrite").length === 2 && posts("save").length === 2);
    expect(posts("rewrite")[1]!.fields).toEqual(posts("rewrite")[0]!.fields);
    expect(text().value).toBe("Newer user draft");
    expect(posts("save").at(-1)!.fields.text).toBe("Newer user draft");
    expect(document.querySelector(".doc-retry")).toBeNull();
    expect(JSON.parse(window.sessionStorage.getItem("document-requests:42")!)).toEqual({});
  });

  it("a stored request survives a reload of the page", () => {
    window.sessionStorage.setItem(
      "document-requests:42",
      JSON.stringify({ "1": { op: "generate", id: "1", request_id: "00000000-0000-4000-8000-000000000000" } }),
    );
    setup(data({ canGenerate: false }));
    expect(find(".doc-retry button").getAttribute("title")).toBe("KI-Anfrage erneut versuchen");
    // A pending retry makes the paragraph tools usable even without AI access.
    expect(document.querySelector(".para-bar")).not.toBeNull();
  });

  it("the paragraph tools act on the caret's paragraph; a new click is a new request", async () => {
    setup(data({ documents: [doc(1, "Anrede,\n\nErster Absatz\n\nZweiter Absatz")] }));
    const editor = text();
    button("Kürzer")!.click();
    flushSync();
    expect(find("#para-bar-label").textContent).toMatch(/Erst den Cursor/);
    expect(actions.posted).toHaveLength(0);
    editor.setSelectionRange(16, 16);
    editor.dispatchEvent(new Event("click"));
    flushSync();
    expect(find("#para-bar-label").textContent).toMatch(/Absatz 2/);
    actions.respond = (post) =>
      posts("paragraph").length === 1
        ? { type: "failure", status: 400, data: { errors: { __all__: ["Provider down"] } } }
        : { type: "success", data: { op: post.action, selected: 1, notice: "KI-Text erstellt." } };
    button("Kürzer")!.click();
    await until(() => document.querySelector("[role=alert]"));
    const first = posts("paragraph")[0]!.fields;
    expect([first.mode, first.paragraph, first.paragraph_text]).toEqual(["shorter", "1", "Erster Absatz"]);
    // The server answered: no "Erneut versuchen" for a paragraph.
    expect(document.querySelector(".doc-retry")).toBeNull();
    button("Konkreter")!.click();
    await until(() => posts("paragraph").length === 2);
    expect(posts("paragraph")[1]!.fields.mode).toBe("concrete");
    expect(posts("paragraph")[1]!.fields.request_id).not.toBe(first.request_id);
  });

  it("outline ticks autosave; the open parts and the evidence follow the text", async () => {
    setup();
    expect(all(".evidence-chip")).toHaveLength(2);
    type(text(), "Ich arbeite täglich mit Python.");
    expect(all(".evidence-chip").map((chip) => chip.textContent?.trim())).toEqual(["+ Kubernetes Betrieb"]);
    find<HTMLButtonElement>(".outline-item").click();
    flushSync();
    expect(all(".outline-item")[0]!.getAttribute("aria-pressed")).toBe("true");
    expect(find(".panel-count").textContent).toBe("1 von 5");
    expect(all(".open-part button").map((node) => node.textContent?.replace(/\s+/g, " ").trim())).toEqual([
      "„Motivation“ schreiben KI",
      "„Qualifikation“ schreiben KI",
      "„Mehrwert & Passung“ schreiben KI",
      "„Schluss“ schreiben KI",
    ]);
    await sleep(650);
    await until(() => posts("save").length >= 1);
    expect(posts("save").at(-1)!.fields.outline).toBe("anrede");
    // Ticking in a different order is saved in the canonical one.
    all<HTMLButtonElement>(".outline-item")[4]!.click();
    all<HTMLButtonElement>(".outline-item")[2]!.click();
    flushSync();
    await until(() => !find(".doc-status").textContent?.includes("Nicht"));
    await sleep(650);
    await until(() => posts("save").at(-1)!.fields.outline === "anrede,qualifikation,schluss");
    find<HTMLButtonElement>(".evidence-chip").click();
    await until(() => posts("paragraph").length === 1);
    expect(posts("paragraph")[0]!.fields).toMatchObject({ mode: "evidence", evidence: "Kubernetes Betrieb" });
    find<HTMLButtonElement>(".open-part button").click();
    await until(() => posts("paragraph").length === 2);
    expect(posts("paragraph")[1]!.fields).toMatchObject({ mode: "part", part: "motivation" });
  });

  it("without AI: no draft button, no paragraph bar, the Aufbau points to the settings", () => {
    setup(data({ canGenerate: false, documents: [doc(1, "")], evidence: [] }));
    expect(find(".letter-empty").textContent).toContain("Beginne mit einer Vorlage.");
    expect(button("Entwurf schreiben KI")).toBeUndefined();
    expect(document.querySelector(".para-bar")).toBeNull();
    expect(find('a[href="/settings#ai-own"]').textContent).toBe("Einstellungen");
    expect(find('a[href="#passung"]').textContent).toBe("„Passt die Stelle zu dir?“");
    button("Vorlage einfügen")!.click();
    flushSync();
    expect(text().value).toBe("Dear team\n\nMy application");
  });

  it("the Lebenslauf tab saves the letter first and opens ?doc=cv", async () => {
    setup();
    type(text(), "Unsaved letter");
    reload(props.docs.documents, { cvOpen: true });
    button("Lebenslauf")!.click();
    await until(() => document.querySelector(".cv"));
    expect(posts("save")[0]!.fields.text).toBe("Unsaved letter");
    expect(navigations.at(-1)).toMatch(/\?doc=cv#kommunikation$/);
    expect(find(".cv").textContent).toMatch(/Werkstudentin/);
    expect(find(".cv-status").textContent).toMatch(/Gespeichert, 1 Seite/);
    expect(find(".doc-top .doc-tabs-row")).toBeTruthy();
    expect(find(".panel-card.has-ki > .ai-tag")).toBeTruthy();
    expect(button("Für diese Stelle anpassen")).toBeTruthy();
    expect(find<HTMLAnchorElement>('a[href="/jobs/42/documents/cv/pdf"]').hasAttribute("download")).toBe(true);
  });

  it("word target: the default, the user's hint and the document's own", async () => {
    setup();
    expect(find(".doc-status").textContent).toMatch(/von ca\. 300 Wörtern/);
    type(find<HTMLTextAreaElement>("#document-writing-notes"), "Bitte 250 Wörter");
    expect(find(".doc-status").textContent).toMatch(/von ca\. 250 Wörtern/);
    const field = find<HTMLInputElement>("#document-word-target");
    field.value = "420";
    field.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(find(".doc-status").textContent).toMatch(/von ca\. 420 Wörtern/);
    await sleep(650);
    await until(() => posts("save").length >= 1);
    expect(posts("save").at(-1)!.fields).toMatchObject({ word_target: "420", writing_notes: "Bitte 250 Wörter" });
    field.value = "5";
    field.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(field.value).toBe("");
    expect(find(".doc-status").textContent).toMatch(/von ca\. 250 Wörtern/);
  });

  it("⋯ duplicates, saves a template and downloads Word; + Dokument uses and deletes a template", async () => {
    setup();
    actions.respond = (post) => {
      if (post.action === "create") {
        const id = props.docs.documents.length + 1;
        reload([...props.docs.documents, doc(id, "Copied", { label: "Kopie" })], { selected: id });
        return { type: "success", data: { op: "create", selected: id, notice: "Kopie erstellt" } };
      }
      return { type: "success", data: { op: post.action, selected: 1, notice: "OK" } };
    };
    find<HTMLElement>(".document-more summary").click();
    button("Duplizieren")!.click();
    await until(() => text().value === "Copied");
    expect(posts("create")[0]!.fields).toMatchObject({ kind: "letter", copy_of: "1" });
    expect(posts("create")[0]!.fields.request_id).toBeTruthy();

    window.prompt = () => "Meine Vorlage";
    button("Als Vorlage speichern")!.click();
    await until(() => posts("saveTemplate").length === 1);
    expect(posts("saveTemplate")[0]!.fields).toMatchObject({ id: "3", template_name: "Meine Vorlage" });

    const fromTemplate = all<HTMLButtonElement>(".doc-menu button").find((item) =>
      item.textContent?.includes("Mein Standard"),
    )!;
    await until(() => !fromTemplate.disabled);
    fromTemplate.click();
    await until(() => posts("create").length === 2);
    expect(posts("create")[1]!.fields).toMatchObject({ kind: "letter", template: "7" });
    expect(posts("create")[1]!.fields.request_id).not.toBe(posts("create")[0]!.fields.request_id);
    const remove = find<HTMLButtonElement>('[aria-label="Vorlage „Mein Standard“ löschen"]');
    await until(() => !remove.disabled);
    remove.click();
    await until(() => posts("deleteTemplate").length === 1);
    expect(posts("deleteTemplate")[0]!.fields).toMatchObject({ template: "7" });

    URL.createObjectURL = () => "blob:x";
    URL.revokeObjectURL = () => {};
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await until(() => !button("Als Word herunterladen")!.disabled);
    button("Als Word herunterladen")!.click();
    await until(() => download.mock.calls.length === 1);
    expect(actions.posted.at(-1)!.url).toBe("/jobs/42/documents/4/docx");
    expect((download.mock.contexts[0] as HTMLAnchorElement).download).toBe("Anschreiben Acme.docx");
    download.mockRestore();
  });

  it("a failed download says so", async () => {
    setup();
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 400 }));
    button("PDF herunterladen")!.click();
    await until(() => document.querySelector("[role=alert]"));
    expect(find("[role=alert]").textContent).toContain("Das PDF konnte nicht erstellt werden.");
  });

  it("a same-page ?doc= link switches in place after saving the draft", async () => {
    setup();
    const link = document.createElement("a");
    link.href = "/jobs/42?doc=2#kommunikation";
    link.textContent = "Mail";
    document.body.append(link);
    type(text(), "Draft before the link");
    link.click();
    await until(() => text().value === "Second text");
    expect(posts("save")[0]!.fields.text).toBe("Draft before the link");
    expect(window.location.hash).toBe("#kommunikation");
    // Another job's link is left alone.
    const foreign = document.createElement("a");
    foreign.href = "/jobs/43?doc=2#kommunikation";
    document.body.append(foreign);
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    foreign.addEventListener("click", (e) => e.preventDefault());
    foreign.dispatchEvent(event);
    expect(navigations).toHaveLength(1);
  });

  it("the subject follows the language while it is the automatic one", () => {
    setup(
      data({
        documents: [
          doc(1, "Text", { title: "", label: "Motivationsschreiben", mailSubject: "Bewerbung als Engineer" }),
        ],
      }),
    );
    const title = find<HTMLInputElement>("#document-title");
    expect(title.value).toBe("Bewerbung als Engineer");
    const language = find<HTMLSelectElement>("#document-language");
    language.value = "en";
    language.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(title.value).toBe("Application for Engineer");
    expect(find(".setting-value", find("#document-language").closest("details")!).textContent).toBe("Englisch");
    type(title, "Mein Betreff");
    language.value = "de";
    language.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(title.value).toBe("Mein Betreff");
  });

  it("a contact: letterhead and mail link; removed elsewhere, the choice is cleared and saved", async () => {
    setup(data({ documents: [doc(1, "Text", { contact: 5 })] }), [ada]);
    expect(find(".paper-recipient").textContent).toMatch(/Acme\s*z\. Hd\. Frau Ada\s*Berlin/);
    expect(find(".paper-date").textContent).toBe("Berlin, 31.10.2026");
    expect(find<HTMLAnchorElement>('a[href^="mailto:"]').getAttribute("href")).toBe(
      "mailto:ada%40acme.example?subject=My%20subject&body=Text",
    );
    // "Kontakte verwalten" embeds the contacts card with its own ids.
    find<HTMLButtonElement>(".letter-contacts .add-person").click();
    flushSync();
    expect(find("#contact-documents-name")).toBeTruthy();
    expect(document.querySelector("#contact-name, #job-contacts-title")).toBeNull();
    find<HTMLButtonElement>(".edit-sheet .sheet-close").click();
    flushSync();
    props.contacts = [];
    flushSync();
    expect(find(".paper-recipient").textContent).not.toContain("z. Hd.");
    await sleep(650);
    await until(() => posts("save").length === 1);
    expect(posts("save")[0]!.fields.contact).toBe("");
  });

  it("the page's newer data replaces a clean editor, never unsaved typing", () => {
    setup();
    props.docs = {
      ...props.docs,
      documents: [doc(1, "From another tab", { updatedAt: stamp() }), props.docs.documents[1]!],
    };
    flushSync();
    expect(text().value).toBe("From another tab");
    type(text(), "Typing here");
    props.docs = {
      ...props.docs,
      documents: [doc(1, "Again elsewhere", { updatedAt: stamp() }), props.docs.documents[1]!],
    };
    flushSync();
    expect(text().value).toBe("Typing here");
  });

  it("deleting asks first and opens what the page then selects", async () => {
    setup();
    actions.respond = () => {
      reload([props.docs.documents[1]!], { selected: 2 });
      return { type: "success", data: { op: "delete", selected: null, notice: "Dokument gelöscht" } };
    };
    window.confirm = () => false;
    find<HTMLElement>(".document-more summary").click();
    button("Dokument löschen")!.click();
    expect(posts("delete")).toHaveLength(0);
    window.confirm = () => true;
    button("Dokument löschen")!.click();
    await until(() => text().value === "Second text");
    expect(posts("delete")[0]!.fields).toMatchObject({ id: "1" });
    expect(navigations.at(-1)).toMatch(/\/jobs\/42#kommunikation$/);
    expect(all(".document-tab")).toHaveLength(1);
  });

  it("no documents: the hint, and the limit disables every create", () => {
    setup(data({ documents: [], selected: null }));
    expect(find(".helptext").textContent).toContain("Erstelle ein Motivationsschreiben");
    props.docs = { ...props.docs, documents: [doc(1)], limits: { ...props.docs.limits, documents: 1 } };
    flushSync();
    expect(all<HTMLButtonElement>(".doc-menu > button").every((item) => item.disabled)).toBe(true);
  });
});
