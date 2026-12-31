// The Lebenslauf tab and the Unterlagen card (old
// DocumentList.svelte): the CV preview with the tailored parts marked, the change switches and the layout card as
// documents actions, the own-PDF and empty-profile cards; the card's rows and links. Actions are faked
// (../notes/fake-actions.ts); a reload replaces the props, as the job page's load would.
import { flushSync } from "svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentsData, TailoredCvView } from "#lib/server/features/documents/queries.ts";
import { all, find, html, render } from "../../ui/test/render.ts";
import { toasts } from "../../ui/toast.svelte.ts";
import { FakeActions, until } from "../notes/fake-actions.ts";
import DocumentList from "./DocumentList.svelte";
import TailoredCv from "./TailoredCv.svelte";

const actions = new FakeActions();
vi.mock("$app/forms", () => ({ deserialize: (text: string) => JSON.parse(text) }));
vi.mock("$app/navigation", () => ({ invalidate: async () => actions.refresh(), goto: async () => {} }));

beforeEach(() => {
  actions.posted = [];
  actions.respond = () => ({ type: "success", data: { notice: "Gespeichert" } });
  actions.refresh = () => {};
  vi.stubGlobal("fetch", actions.fetch);
});

function cvView(fields: Partial<TailoredCvView> = {}): TailoredCvView {
  return {
    cv: {
      name: "Ada Lovelace",
      headline: "Data Scientist",
      contacts: ["10115 Berlin", "ada@example.org"],
      summary: "Kurz und gut.",
      experience: [
        {
          id: 1,
          title: "Werkstudentin",
          org: "Acme, Berlin",
          when: "04/2023 – 03/2024",
          description: "Python",
          changed: true,
        },
      ],
      education: [
        { id: 2, title: "B.Sc. Informatik", org: "TU Berlin", when: "seit 10/2020", description: "", changed: false },
      ],
      skills: ["Python", "SQL"],
      languages: ["Englisch C1"],
      changed: ["summary"],
    },
    tailored: true,
    changes: [
      { key: "summary", title: "Kurzprofil auf die Stelle zugeschnitten", why: "Passt zur Rolle", applied: true },
      { key: "experience:1", title: "„Werkstudentin“ gekürzt", why: "", applied: false },
    ],
    layout: "klassisch",
    length: 2,
    language: "en",
    useUpload: false,
    upload: "lebenslauf.pdf",
    updatedAt: new Date("2026-11-02T10:00:00Z"),
    ...fields,
  };
}

let props: { jobId: number; cv: TailoredCvView; canGenerate: boolean };
function mountCv(cv = cvView(), canGenerate = true) {
  const state = $state({ jobId: 42, cv, canGenerate, back: html("<a>Zurück</a>"), tabs: html("<nav>Tabs</nav>") });
  props = state;
  render(TailoredCv, state);
}
const button = (label: string) => all<HTMLButtonElement>("button").find((item) => item.textContent?.trim() === label);

describe("Lebenslauf", () => {
  it("shows the CV with the tailored parts marked, English headings and the length", () => {
    mountCv();
    const cv = find("article.cv");
    expect(cv.getAttribute("aria-label")).toBe("Lebenslauf (Vorschau)");
    expect(all("article.cv h3").map((h) => h.textContent)).toEqual([
      "Profile",
      "Experience",
      "Education",
      "Skills",
      "Languages",
    ]);
    // The name is the preview's h2, so its h3 sections follow the page's h1 in order (axe heading-order).
    expect(find("article.cv h2.cv-name").textContent).toBe("Ada Lovelace");
    expect(find(".cv-text.changed").textContent).toBe("Kurz und gut.");
    expect(all(".cv-row.changed")).toHaveLength(1);
    expect(find(".cv-status").textContent).toMatch(/Gespeichert, 2 Seiten/);
    expect(find("#cv-tailor-title").textContent?.trim()).toBe("Für diese Stelle angepasst");
    expect(find(".panel-card.has-ki .text-meta").textContent).toContain("Grün markiert im Dokument.");
    expect(all<HTMLInputElement>("input[role=switch]").map((input) => input.checked)).toEqual([true, false]);
    expect(find(".change-copy.dropped").textContent).toContain("„Werkstudentin“ gekürzt");
    expect(button("Neu anpassen")).toBeTruthy();
    expect(button("Eigene PDF stattdessen")).toBeTruthy();
    expect(find<HTMLAnchorElement>('a[href="/jobs/42/documents/cv/pdf"]').textContent).toContain("PDF herunterladen");
  });

  it("switches, layouts, length and language are documents actions; the page reloads", async () => {
    mountCv();
    let reloads = 0;
    actions.refresh = () => void reloads++;
    all<HTMLInputElement>("input[role=switch]")[1]!.click();
    await until(() => reloads === 1);
    expect(actions.posted[0]).toMatchObject({ url: "/jobs/42/documents?/cvToggle", fields: { key: "experience:1" } });
    button("Modern")!.click();
    await until(() => reloads === 2);
    expect(actions.posted[1]).toMatchObject({ action: "cvSettings", fields: { layout: "modern" } });
    const length = find<HTMLSelectElement>("#cv-length");
    length.value = "1";
    length.dispatchEvent(new Event("change", { bubbles: true }));
    await until(() => reloads === 3);
    expect(actions.posted[2]!.fields).toEqual({ length: "1" });
    button("Eigene PDF stattdessen")!.click();
    await until(() => reloads === 4);
    expect(actions.posted[3]!.fields).toEqual({ use_upload: "true" });
    // No toast for a setting; the status line says it is saved.
    expect(toasts.items).toHaveLength(0);
  });

  it("tailoring says what it did, or why not", async () => {
    mountCv(cvView({ tailored: false, changes: [] }));
    expect(find("#cv-tailor-title").textContent?.trim()).toBe("Für diese Stelle anpassen");
    actions.respond = () => ({
      type: "failure",
      status: 400,
      data: { errors: { __all__: ["Die Anpassung hat nicht geklappt. Bitte erneut versuchen."] } },
    });
    button("Für diese Stelle anpassen")!.click();
    await until(() => document.querySelector("[role=alert]"));
    expect(find("[role=alert]").textContent).toContain("Die Anpassung hat nicht geklappt.");
    actions.respond = () => ({
      type: "success",
      data: { op: "cvTailor", notice: "Für diese Stelle angepasst. Bitte prüfe die Änderungen." },
    });
    actions.refresh = () => {
      props.cv = cvView({ changes: [] });
    };
    button("Für diese Stelle anpassen")!.click();
    await until(() => toasts.items.length === 1);
    expect(toasts.items[0]!.text).toBe("Für diese Stelle angepasst. Bitte prüfe die Änderungen.");
    expect(find(".panel-card.has-ki").textContent).toContain("Die KI hat nichts geändert: dein Lebenslauf passt so.");
  });

  it("the own PDF, an empty profile and no AI each say so", () => {
    mountCv(cvView({ useUpload: true }));
    expect(find(".cv-upload").textContent).toContain("Für diese Bewerbung lädst du „lebenslauf.pdf“ aus deinem Profil");
    expect(find(".cv-status").textContent).toMatch(/eigene PDF/);
    expect(button("Eigene PDF stattdessen")).toBeUndefined();
    button("Angepassten Lebenslauf verwenden")!.click();
    expect(actions.posted.at(-1)?.fields).toEqual({ use_upload: "false" });
    props.cv = cvView({
      useUpload: false,
      tailored: false,
      cv: { ...cvView().cv, experience: [], education: [], skills: [] },
    });
    props.canGenerate = false;
    flushSync();
    expect(find(".cv-upload h2").textContent).toBe("Dein Bewerberprofil ist noch leer");
    expect(document.querySelector("article.cv")).toBeNull();
    expect(button("Für diese Stelle anpassen")).toBeUndefined();
    expect(find('a[href="/settings#ai-own"]').textContent).toBe("Einstellungen");
  });
});

describe("Unterlagen", () => {
  const docs = (fields: Partial<DocumentsData> = {}) =>
    ({
      documents: [
        {
          id: 3,
          kind: "letter",
          label: "Motivationsschreiben",
          text: "Entwurf",
          updatedAt: new Date("2026-11-04T10:00:00Z"),
        },
        { id: 4, kind: "text", label: "Nachfrage", text: " ", updatedAt: new Date("2026-11-05T10:00:00Z") },
      ],
      tailoredCv: { tailored: true, updatedAt: new Date("2026-11-03T23:30:00Z") },
      cv: { upload: "cv.pdf" },
      ...fields,
    }) as unknown as DocumentsData;

  it("lists the CV, the tailored CV and each document with links into the document view", () => {
    render(DocumentList, { docs: docs() });
    const rows = all("li").map((li) =>
      [...li.querySelectorAll(".doc-name, .doc-sub")].map((part) => part.textContent?.trim()).join(" "),
    );
    expect(rows).toEqual([
      "Lebenslauf Standard-Version, cv.pdf",
      "Lebenslauf (angepasst) Für diese Stelle, geändert 04.11.",
      "Motivationsschreiben Entwurf, geändert 04.11.",
      "Nachfrage Noch leer",
    ]);
    expect(all<HTMLAnchorElement>("li a").map((a) => a.getAttribute("href"))).toEqual([
      "?doc=cv#kommunikation",
      "?doc=cv#kommunikation",
      "?doc=3#kommunikation",
      "?doc=4#kommunikation",
    ]);
    expect(find(".doc-sub.draft").textContent).toContain("Entwurf");
    expect(find("a.add").textContent).toBe("Weiteres Dokument");
  });

  it("without a CV or documents: the profile and 'Anschreiben schreiben'", () => {
    render(DocumentList, { docs: docs({ documents: [], tailoredCv: null, cv: { upload: "" } as TailoredCvView }) });
    expect(find("li a").getAttribute("href")).toBe("/profile");
    expect(find("li").textContent).toContain("Noch nicht hochgeladen, im Profil");
    expect(all("li")).toHaveLength(1);
    expect(find("a.add").textContent).toBe("Anschreiben schreiben");
    expect(find("a.add").getAttribute("href")).toBe("#kommunikation");
  });
});
