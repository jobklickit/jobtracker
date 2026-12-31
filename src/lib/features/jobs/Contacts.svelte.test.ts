// The "Ansprechperson" card: adding keeps newer typing and
// other drafts, a person opens to edit or remove, refusals and network errors keep the input. The letter's
// recipient mode is phase 7. The person the ad names (KI) is offered with "Übernehmen" until saved.
import { flushSync } from "svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { all, find, render } from "../../ui/test/render.ts";
import type { PageContact } from "../../server/features/jobs/page.ts";
import { deferred, fakeFetch, input, server, settle, submit } from "./fake-actions.ts";
import Contacts from "./Contacts.svelte";

vi.mock("$app/forms", async () => (await import("./fake-actions.ts")).forms);
vi.mock("$app/navigation", async () => (await import("./fake-actions.ts")).navigation);

function contact(id = 1, overrides: Partial<PageContact> = {}): PageContact {
  return {
    id,
    salutation: "Frau",
    name: "Ada",
    role: "Recruiting",
    email: "ada@example.org",
    phone: "+49 (0) 30 123",
    ...overrides,
  };
}

let props: { contacts: PageContact[]; suggestion?: { name: string; role: string } | null };

function mount(contacts = [contact()], suggestion: { name: string; role: string } | null = null) {
  const state = $state({ contacts, suggestion });
  props = state;
  render(Contacts, props);
  const letter = document.createElement("textarea");
  letter.id = "letter";
  letter.value = "My unsaved letter";
  document.body.append(letter);
  window.confirm = () => true;
}

function addPerson() {
  find<HTMLButtonElement>(".add-person").click();
  flushSync();
}

beforeEach(() => {
  server.reset();
  vi.stubGlobal("fetch", fakeFetch);
});

describe("contacts", () => {
  it("lists people with mail and phone links", () => {
    mount([contact(), contact(2, { salutation: "", name: "Bob", role: "", email: "", phone: "intern" })]);
    const [ada, bob] = all("[data-contact-id]");
    expect(ada!.querySelector("strong")!.textContent).toBe("Frau Ada");
    expect(ada!.querySelector<HTMLAnchorElement>('a[href^="mailto:"]')!.href).toBe("mailto:ada%40example.org");
    expect(ada!.querySelector<HTMLAnchorElement>('a[href^="tel:"]')!.href).toBe("tel:+49030123");
    expect(bob!.querySelector("a")).toBeNull();
    expect(bob!.textContent).toContain("intern");
  });

  it("adds a person once, clears only what was saved and stays open with newer typing", async () => {
    mount();
    const letter = find<HTMLTextAreaElement>("#letter");
    addPerson();
    input("#contact-name", "New recruiter");
    input("#contact-email", "new@example.org");
    const pending = deferred();
    server.respond = () => pending.promise;
    submit("#contact-sheet");
    await settle();
    submit("#contact-sheet");
    await settle();
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]).toEqual({
      action: "addContact",
      fields: { salutation: "", name: "New recruiter", role: "", email: "new@example.org", phone: "" },
    });
    input("#contact-name", "Continued typing during request");
    letter.focus();
    props.contacts = [contact(), contact(2, { salutation: "", name: "New recruiter", email: "new@example.org" })];
    pending.resolve({ type: "success", status: 200, data: { notice: "Ansprechperson gespeichert" } });
    await settle();
    expect(all("[data-contact-id]")).toHaveLength(2);
    expect(find<HTMLInputElement>("#contact-name").value).toBe("Continued typing during request");
    expect(find<HTMLInputElement>("#contact-email").value).toBe("");
    expect(document.querySelector("#contact-sheet")).not.toBeNull();
    expect(find("#letter")).toBe(letter);
    expect(letter.value).toBe("My unsaved letter");
    expect(document.activeElement).toBe(letter);
  });

  it("opens a person to edit and remove", async () => {
    mount();
    find<HTMLButtonElement>(".contact-open").click();
    flushSync();
    expect(find<HTMLInputElement>("#contact-name").value).toBe("Ada");
    expect(find<HTMLSelectElement>("#contact-salutation").value).toBe("Frau");
    expect(find<HTMLInputElement>("#contact-role").value).toBe("Recruiting");
    input("#contact-role", "Teamlead");
    server.respond = () => {
      props.contacts = [contact(1, { role: "Teamlead" })];
      return { type: "success", status: 200, data: { notice: "Ansprechperson gespeichert" } };
    };
    submit("#contact-sheet");
    await settle();
    expect(server.requests.at(-1)).toEqual({
      action: "updateContact",
      fields: {
        contact: "1",
        salutation: "Frau",
        name: "Ada",
        role: "Teamlead",
        email: "ada@example.org",
        phone: "+49 (0) 30 123",
      },
    });
    expect(document.querySelector("#contact-sheet")).toBeNull();
    expect(find("[data-contact-id]").textContent).toContain("Teamlead");

    find<HTMLButtonElement>(".contact-open").click();
    flushSync();
    let asked = "";
    window.confirm = (question) => ((asked = String(question)), false);
    find<HTMLButtonElement>(".sheet-delete").click();
    await settle();
    expect(asked).toBe("Diese Ansprechperson entfernen?");
    expect(server.requests).toHaveLength(1);
    window.confirm = () => true;
    server.respond = () => {
      props.contacts = [];
      return { type: "success", status: 200, data: { notice: "Ansprechperson entfernt" } };
    };
    find<HTMLButtonElement>(".sheet-delete").click();
    await settle();
    expect(server.requests.at(-1)).toEqual({ action: "deleteContact", fields: { contact: "1" } });
    expect(all("[data-contact-id]")).toHaveLength(0);
    expect(document.querySelector("#contact-sheet")).toBeNull();
    expect(find("#letter").textContent ?? "").toBe("");
    expect(find<HTMLTextAreaElement>("#letter").value).toBe("My unsaved letter");
  });

  it("keeps the input through a refusal and a network error, then saves and closes", async () => {
    mount();
    addPerson();
    input("#contact-name", "Draft");
    input("#contact-email", "bad");
    server.respond = () => ({
      type: "failure",
      status: 400,
      data: { errors: { email: ["Bitte gültige E-Mail-Adresse eingeben."] } },
    });
    submit("#contact-sheet");
    await settle();
    expect(find("#contact-sheet").textContent).toContain("Bitte gültige E-Mail-Adresse eingeben.");
    expect(find<HTMLInputElement>("#contact-email").value).toBe("bad");
    expect(find("#contact-email").getAttribute("aria-invalid")).toBe("true");
    expect(all("[data-contact-id]")).toHaveLength(1);
    input("#contact-email", "valid@example.org");
    server.respond = () => {
      throw new TypeError("Offline");
    };
    submit("#contact-sheet");
    await settle();
    expect(find("#contact-sheet").textContent).toContain("Nicht gespeichert. Bitte erneut versuchen.");
    expect(find<HTMLInputElement>("#contact-name").value).toBe("Draft");
    server.reset();
    submit("#contact-sheet");
    await settle();
    expect(server.requests).toHaveLength(1);
    expect(document.querySelector("#contact-sheet")).toBeNull();
  });

  it("asks for a name before saving and guards an unsaved person", async () => {
    mount([]);
    expect(find(".overview-contacts").textContent).toContain(
      "Speichere Namen, E-Mail und Telefon deiner Kontakte zur Stelle.",
    );
    addPerson();
    input("#contact-role", "Recruiting");
    submit("#contact-sheet");
    await settle();
    expect(server.requests).toHaveLength(0);
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
  });

  it("offers the person the ad names until someone of that name is saved", async () => {
    mount([contact()], { name: "Miriam Keller", role: "Recruiting" });
    expect(find(".suggestion").textContent).toContain("Miriam Keller");
    expect(find(".suggestion .initials").textContent).toBe("MK");
    expect(document.querySelector(".card-head .ai-tag")).not.toBeNull();
    find<HTMLButtonElement>(".adopt").click();
    await settle();
    expect(server.requests).toEqual([
      {
        action: "addContact",
        fields: { salutation: "", name: "Miriam Keller", role: "Recruiting", email: "", phone: "" },
      },
    ]);
    props.contacts = [...props.contacts, contact(2, { salutation: "", name: "miriam keller", role: "Recruiting" })];
    flushSync();
    expect(document.querySelector(".suggestion")).toBeNull();
    expect(document.querySelector(".ai-tag")).toBeNull();
  });

  it("shows a refused adoption", async () => {
    server.respond = () => ({
      type: "failure",
      status: 400,
      data: { errors: { __all__: ["Höchstens 20 Ansprechpersonen pro Bewerbung."] } },
    });
    mount([], { name: "Miriam Keller", role: "" });
    find<HTMLButtonElement>(".adopt").click();
    await settle();
    expect(find("[role=alert]").textContent).toContain("Höchstens 20 Ansprechpersonen");
  });
});
