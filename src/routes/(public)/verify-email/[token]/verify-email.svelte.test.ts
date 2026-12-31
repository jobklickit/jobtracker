// The confirmation link's page: confirmed or not, and the way on (into the app, or to the login).
import { describe, expect, it } from "vitest";
import { find, render } from "#lib/ui/test/render.ts";
import Page from "./+page.svelte";

const SITE = {
  publicSiteUrl: "https://jobklick.it",
  appSiteUrl: "https://app.jobklick.it",
  signedIn: false,
};

type Props = Parameters<typeof Page>[1];

function mountPage(verified: boolean, signedIn: boolean) {
  const data = { site: { ...SITE, signedIn }, verified } as Props["data"];
  return render(Page, { data, params: { token: "t" } } as Props);
}

const button = () => find<HTMLAnchorElement>(".actions a");

describe("verify-email page", () => {
  it("confirmed, signed in: on into the app", () => {
    mountPage(true, true);
    expect(find("h1").textContent).toBe("E-Mail-Adresse bestätigt");
    expect(find(".notice").textContent).toBe("Danke! Deine E-Mail-Adresse ist bestätigt.");
    expect([button().getAttribute("href"), button().textContent?.trim()]).toEqual(["/", "Weiter zu jobklick.it"]);
  });

  it("confirmed, signed out: to the login", () => {
    mountPage(true, false);
    expect([button().getAttribute("href"), button().textContent?.trim()]).toEqual(["/login", "Anmelden"]);
  });

  it("a link that no longer works says how to get a new one", () => {
    mountPage(false, true);
    expect(find("h1").textContent).toBe("Link abgelaufen");
    expect(find(".notice.error").textContent).toBe("Dieser Bestätigungslink ist ungültig oder abgelaufen.");
    expect(find(".wrap > p:not(.notice)").textContent?.trim()).toBe(
      "Über jeder Seite der App kannst du dir einen neuen Link schicken lassen.",
    );
  });
});
