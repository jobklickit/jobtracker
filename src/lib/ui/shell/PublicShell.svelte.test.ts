// The signed-out chrome: the top bar's links, the footer's feedback link.
import { describe, expect, it } from "vitest";
import { all, find, html, render } from "../test/render.ts";
import PublicShell from "./PublicShell.svelte";
import type { Site } from "./shell.ts";

const SITE: Site = {
  publicSiteUrl: "https://jobklick.it",
  appSiteUrl: "https://app.jobklick.it",
  signedIn: false,
};

// render() mounts into a <main> of its own, so the shell's is "main main".
function mountShell(address: string, site: Partial<Site> = {}) {
  const url = new URL(address, "http://localhost");
  render(PublicShell, {
    site: { ...SITE, ...site },
    url,
    route: "/(public)/login",
    children: html('<div class="wrap"><h1>Seite</h1></div>'),
  });
}

describe("PublicShell", () => {
  it("signed out: brand, Anmelden (no Registrieren), the theme toggle; no feedback link", () => {
    mountShell("/login");
    expect(all(".navbar > a").map((link) => [link.getAttribute("href"), link.textContent])).toEqual([
      ["/", "jobklick.it"],
      ["/login", "Anmelden"],
    ]);
    expect(find('.navbar a[href="/login"]').getAttribute("aria-current")).toBe("page");
    expect(find(".navbar .nav-right .theme-toggle")).toBeTruthy();
    expect(find("main main").getAttribute("data-route")).toBe("/(public)/login");
    expect(all(".site-footer a").map((link) => link.getAttribute("href"))).toEqual([
      "/impressum",
      "/datenschutz",
      "/nutzungsbedingungen",
      "https://jobklick.it/docs/",
    ]);
  });

  it("signed in: no sign-in links, and the footer offers feedback on this page", () => {
    mountShell("/datenschutz?x=1", { signedIn: true });
    expect(all(".navbar > a").map((link) => link.getAttribute("href"))).toEqual(["/"]);
    expect(find(".site-footer a:last-child").getAttribute("href")).toBe("/feedback?seite=%2Fdatenschutz%3Fx%3D1");
  });
});
