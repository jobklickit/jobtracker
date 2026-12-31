// The registration page: errors under their fields, the password rules, the notices.
import { describe, expect, it, vi } from "vitest";
import { PASSWORD_RULES } from "#lib/schemas/auth.ts";
import { all, find, render } from "#lib/ui/test/render.ts";
import Page from "./+page.svelte";

vi.mock("$app/forms", () => ({ enhance: () => ({ destroy() {} }) }));

const SITE = {
  publicSiteUrl: "https://jobklick.it",
  appSiteUrl: "https://app.jobklick.it",
  signedIn: false,
};

type Props = Parameters<typeof Page>[1];

function mountRegister(props: { data?: Partial<Props["data"]>; form?: Props["form"] } = {}) {
  const data = { site: SITE, notices: [], ...props.data } as Props["data"];
  return render(Page, { data, form: props.form ?? null, params: {} } as Props);
}

/** The messages under the field that holds `name`. */
const fieldErrors = (name: string) =>
  all(".errorlist", find(`input[name="${name}"]`).closest(".field") ?? undefined).map((node) => node.textContent);

describe("register page", () => {
  it("has the four fields, the password rules as help and the terms with their links", () => {
    mountRegister();
    expect(all<HTMLInputElement>("form.auth input").map((input) => [input.name, input.type])).toEqual([
      ["email", "email"],
      ["password1", "password"],
      ["password2", "password"],
      ["terms", "checkbox"],
    ]);
    expect(find<HTMLInputElement>('input[name="email"]').maxLength).toBe(254);
    expect(find<HTMLInputElement>('input[name="password1"]').autocomplete).toBe("new-password");
    expect(find('input[name="password1"]').closest(".field")?.querySelector(".helptext")?.textContent).toBe(
      PASSWORD_RULES,
    );
    const terms = find('input[name="terms"]').closest("label") as HTMLLabelElement;
    expect(terms.classList.contains("check")).toBe(true);
    expect(terms.textContent?.replace(/\s+/g, " ").trim()).toBe(
      "Ich bin mindestens 18 Jahre alt und akzeptiere die Nutzungsbedingungen. Datenschutz",
    );
    expect(all<HTMLAnchorElement>("a", terms).map((link) => [link.getAttribute("href"), link.target])).toEqual([
      ["/nutzungsbedingungen", "_blank"],
      ["/datenschutz", "_blank"],
    ]);
    expect(find("button[type=submit]").textContent?.trim()).toBe("Konto erstellen");
    expect(find(".subtitle").textContent?.replace(/\s+/g, " ").trim()).toBe(
      "Du wurdest eingeladen. Behalte den Überblick über deine Bewerbungen. Schon ein Konto? Anmelden",
    );
  });

  it("shows each message under its field and keeps the e-mail and the ticked box, never the passwords", () => {
    mountRegister({
      form: {
        errors: {
          email: ["Mit dieser E-Mail gibt es schon ein Konto. Melde dich an."],
          password2: ["Die Passwörter stimmen nicht überein."],
        },
        values: { email: "ada@example.org", terms: "on" },
      },
    });
    expect(fieldErrors("email")).toEqual(["Mit dieser E-Mail gibt es schon ein Konto. Melde dich an."]);
    expect(fieldErrors("password1")).toEqual([]);
    expect(fieldErrors("password2")).toEqual(["Die Passwörter stimmen nicht überein."]);
    expect(find('input[name="email"]').getAttribute("aria-invalid")).toBe("true");
    expect(find('input[name="password1"]').getAttribute("aria-invalid")).toBe("false");
    expect(find<HTMLInputElement>('input[name="email"]').value).toBe("ada@example.org");
    expect(find<HTMLInputElement>('input[name="password1"]').value).toBe("");
    expect(find<HTMLInputElement>('input[name="terms"]').checked).toBe(true);
    expect(document.querySelector('form.auth > [role="alert"]')).toBeNull();
  });

  it("an unticked terms box gets its message under the box", () => {
    mountRegister({
      form: { errors: { terms: ["Bitte bestätige das, um ein Konto anzulegen."] }, values: { email: "a@b.de" } },
    });
    expect(fieldErrors("terms")).toEqual(["Bitte bestätige das, um ein Konto anzulegen."]);
    expect(find<HTMLInputElement>('input[name="terms"]').checked).toBe(false);
  });

  it("shows a notice the server left", () => {
    mountRegister({ data: { notices: [{ text: "Dieser Einladungslink gilt nicht mehr.", kind: "error" }] } });
    expect(find(".notice.error").textContent).toBe("Dieser Einladungslink gilt nicht mehr.");
  });
});
