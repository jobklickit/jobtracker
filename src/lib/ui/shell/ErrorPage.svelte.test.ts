import { describe, expect, it } from "vitest";
import { all, find, render } from "../test/render.ts";
import ErrorPage from "./ErrorPage.svelte";

const link = (text: string) => all<HTMLAnchorElement>("a").find((anchor) => anchor.textContent?.trim() === text);

describe("error page: 404 jokes only for a missing page", () => {
  it("404 shows the Passung joke, the ways on and the address in the feedback link", () => {
    render(ErrorPage, { status: 404, path: "/gibt-es-nicht?x=1" });
    expect(find("h1").textContent).toBe("Diese Seite passt leider gar nicht.");
    expect(find(".error-code").textContent).toBe("404");
    expect(find(".error-pill").textContent).toBe("Passung 0 von 8");
    expect(link("Zum Start")?.getAttribute("href")).toBe("/");
    expect(link("Jobs")?.getAttribute("href")).toBe("/entdecken");
    expect(link("Stelle hinzufügen")?.getAttribute("href")).toBe("/jobs/new");
    expect(link("Start, im Archiv")?.getAttribute("href")).toBe("/?offline=1");
    expect(link("Sag uns Bescheid")?.getAttribute("href")).toBe("/feedback?seite=%2Fgibt-es-nicht%3Fx%3D1");
    expect(document.title).toBe("Seite nicht gefunden");
  });

  it("other errors are a calm retry, without the jokes", () => {
    render(ErrorPage, { status: 502, path: "/jobs/1" });
    expect(find("h1").textContent).toBe("Da ist etwas schiefgelaufen.");
    expect(document.querySelector(".error-pill")).toBeNull();
    expect(find(".error-code").textContent).toBe("502");
    expect(find(".actions button").getAttribute("aria-label")).toBe("Seite erneut laden");
    expect(find(".helptext").textContent).toMatch(/Sag uns Bescheid/);
    expect(link("Sag uns Bescheid")?.getAttribute("href")).toBe("/feedback?seite=%2Fjobs%2F1");
    expect(document.title).toBe("Fehler");
  });
});
