// The login page: notices in place, field errors and messages that belong to no field, the values sent along.
import { describe, expect, it, vi } from "vitest";
import { all, find, render } from "#lib/ui/test/render.ts";
import Page from "./+page.svelte";

vi.mock("$app/forms", () => ({ enhance: () => ({ destroy() {} }) }));

const SITE = {
  publicSiteUrl: "https://jobklick.it",
  appSiteUrl: "https://app.jobklick.it",
  signedIn: false,
};

type Props = Parameters<typeof Page>[1];

function mountLogin(props: { data?: Partial<Props["data"]>; form?: Props["form"] } = {}) {
  const data = { site: SITE, next: "", notices: [], ...props.data } as Props["data"];
  return render(Page, { data, form: props.form ?? null, params: {} } as Props);
}

describe("login page", () => {
  it("posts e-mail, password and next to its own default action", () => {
    mountLogin({ data: { next: "/jobs/7" } });
    const form = find<HTMLFormElement>("form.auth");
    expect(form.getAttribute("method")).toBe("post");
    expect(form.hasAttribute("action")).toBe(false);
    const username = find<HTMLInputElement>('input[name="username"]');
    expect(username.type).toBe("email");
    expect(username.autocomplete).toBe("username");
    expect(username.maxLength).toBe(254);
    expect(find(`label[for="${username.id}"]`).textContent).toBe("E-Mail");
    expect(find<HTMLInputElement>('input[name="password"]').autocomplete).toBe("current-password");
    expect(find<HTMLInputElement>('input[name="next"]').value).toBe("/jobs/7");
    expect(find("button[type=submit]").textContent?.trim()).toBe("Anmelden");
    // No way to sign up from here: accounts need an invitation link.
    expect(find(".subtitle").textContent).toContain("nur mit einem Einladungslink");
    expect(all<HTMLAnchorElement>(".subtitle a").map((link) => link.getAttribute("href"))).toEqual([
      "/funktionen",
      "https://jobklick.it/",
    ]);
    // Right under the password.
    const forgot = find<HTMLAnchorElement>('form.auth a[href="/forgot-password"]');
    expect(forgot.textContent).toBe("Passwort vergessen?");
    expect(forgot.parentElement?.previousElementSibling?.querySelector('input[name="password"]')).not.toBeNull();
  });

  it("shows the notices in place, error notices as errors", () => {
    mountLogin({
      data: {
        notices: [
          { text: "Du bist abgemeldet.", kind: "success" },
          { text: "Dieser Einladungslink gilt nicht mehr.", kind: "error" },
        ],
      },
    });
    const notices = all(".notice");
    expect(notices.map((notice) => notice.textContent)).toEqual([
      "Du bist abgemeldet.",
      "Dieser Einladungslink gilt nicht mehr.",
    ]);
    expect(notices.map((notice) => notice.classList.contains("error"))).toEqual([false, true]);
    expect(notices[1]?.querySelector("svg.lucide")).not.toBeNull();
  });

  it("shows messages that belong to no field below the fields and keeps the e-mail, not the password", () => {
    mountLogin({
      form: {
        errors: { __all__: ["E-Mail oder Passwort stimmt nicht."] },
        values: { username: "ada@example.org", next: "/profile" },
      },
    });
    const alert = find('form.auth [role="alert"]');
    expect(alert.textContent?.trim()).toBe("E-Mail oder Passwort stimmt nicht.");
    expect(alert.classList.contains("warn")).toBe(true);
    // Below the fields, before the button row.
    expect(alert.previousElementSibling?.querySelector('input[name="password"]')).toBeNull();
    expect(alert.nextElementSibling?.classList.contains("actions")).toBe(true);
    expect(find<HTMLInputElement>('input[name="username"]').value).toBe("ada@example.org");
    expect(find<HTMLInputElement>('input[name="password"]').value).toBe("");
    expect(find<HTMLInputElement>('input[name="next"]').value).toBe("/profile");
  });
});
