// Passwort vergessen: one field, the same answer for every address, the form kept for another try.
import { describe, expect, it, vi } from "vitest";
import { all, find, render } from "#lib/ui/test/render.ts";
import Page from "./+page.svelte";

vi.mock("$app/forms", () => ({ enhance: () => ({ destroy() {} }) }));

const SITE = {
  publicSiteUrl: "https://jobklick.it",
  appSiteUrl: "https://app.jobklick.it",
  signedIn: false,
};
const SENT = "Wenn es ein Konto mit dieser Adresse gibt, haben wir dir eine E-Mail geschickt.";

type Props = Parameters<typeof Page>[1];

function mountPage(form: Props["form"] = null) {
  return render(Page, { data: { site: SITE }, form, params: {} } as Props);
}

describe("forgot-password page", () => {
  it("posts the address to its own action and leads back to the login", () => {
    mountPage();
    const form = find<HTMLFormElement>("form.auth");
    expect(form.getAttribute("method")).toBe("post");
    expect(form.hasAttribute("action")).toBe(false);
    const email = find<HTMLInputElement>('input[name="email"]');
    expect([email.type, email.autocomplete, email.maxLength, email.required]).toEqual(["email", "email", 254, true]);
    expect(find("button[type=submit]").textContent?.trim()).toBe("Link senden");
    expect(find<HTMLAnchorElement>(".subtitle a").getAttribute("href")).toBe("/login");
    expect(all(".notice")).toHaveLength(0);
  });

  it("shows the one answer and keeps the form", () => {
    mountPage({ notice: SENT });
    expect(find(".notice").textContent).toBe(SENT);
    expect(find(".notice").classList.contains("error")).toBe(false);
    expect(find<HTMLInputElement>('input[name="email"]').value).toBe("");
  });

  it("shows a malformed address's message under the field and keeps what was typed", () => {
    mountPage({ errors: { email: ["Bitte gültige E-Mail-Adresse eingeben."] }, values: { email: "kaputt" } });
    expect(find('input[name="email"]').closest(".field")?.querySelector(".errorlist")?.textContent).toBe(
      "Bitte gültige E-Mail-Adresse eingeben.",
    );
    expect(find<HTMLInputElement>('input[name="email"]').value).toBe("kaputt");
    expect(all(".notice")).toHaveLength(0);
  });
});
