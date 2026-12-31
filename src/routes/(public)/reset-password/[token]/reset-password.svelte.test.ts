// Neues Passwort: the two fields with the rules, or the way to a new link when this one is used up.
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
const INVALID = "Dieser Link ist ungültig oder abgelaufen. Fordere einfach einen neuen an.";

type Props = Parameters<typeof Page>[1];

function mountPage(invalid = "", form: Props["form"] = null) {
  const data = { site: SITE, invalid, passwordRules: PASSWORD_RULES } as Props["data"];
  return render(Page, { data, form, params: { token: "abc" } } as Props);
}

describe("reset-password page", () => {
  it("asks for the new password twice, with the rules", () => {
    mountPage();
    expect(
      all<HTMLInputElement>("form.auth input").map((input) => [input.name, input.type, input.autocomplete]),
    ).toEqual([
      ["new_password1", "password", "new-password"],
      ["new_password2", "password", "new-password"],
    ]);
    expect(find('input[name="new_password1"]').closest(".field")?.querySelector(".helptext")?.textContent).toBe(
      PASSWORD_RULES,
    );
    expect(find(`label[for="${find('input[name="new_password2"]').id}"]`).textContent).toBe(
      "Neues Passwort wiederholen",
    );
    expect(find("button[type=submit]").textContent?.trim()).toBe("Passwort speichern");
    expect(find("form.auth").hasAttribute("action")).toBe(false);
  });

  it("shows the rules' messages under the second field", () => {
    mountPage("", { errors: { new_password2: ["Die beiden Passwörter sind nicht identisch."] }, values: {} });
    expect(find('input[name="new_password2"]').closest(".field")?.querySelector(".errorlist")?.textContent).toBe(
      "Die beiden Passwörter sind nicht identisch.",
    );
    expect(find('input[name="new_password2"]').getAttribute("aria-invalid")).toBe("true");
  });

  it("a used or expired link: no form, the way to a new one", () => {
    mountPage(INVALID);
    expect(document.querySelector("form")).toBeNull();
    expect(find(".notice.error").textContent).toBe(INVALID);
    const link = find<HTMLAnchorElement>('a[href="/forgot-password"]');
    expect(link.textContent?.trim()).toBe("Neuen Link anfordern");
  });
});
