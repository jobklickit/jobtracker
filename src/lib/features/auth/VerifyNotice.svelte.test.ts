// The notice above every signed-in page until the address is confirmed: a plain form that works without JS.
import { describe, expect, it } from "vitest";
import { find, render } from "../../ui/test/render.ts";
import VerifyNotice from "./VerifyNotice.svelte";

describe("VerifyNotice", () => {
  it("asks to confirm and posts to /verify-email with the page to come back to", () => {
    render(VerifyNotice, { next: "/jobs/7?tab=notizen" });
    expect(find(".verify-notice p").textContent).toBe(
      "Bitte bestätige deine E-Mail-Adresse mit dem Link, den wir dir geschickt haben.",
    );
    const form = find<HTMLFormElement>(".verify-notice form");
    expect(form.getAttribute("method")).toBe("post");
    expect(form.getAttribute("action")).toBe("/verify-email");
    expect(find<HTMLInputElement>('input[name="next"]', form).value).toBe("/jobs/7?tab=notizen");
    const button = find<HTMLButtonElement>("button", form);
    expect(button.type).toBe("submit");
    expect(button.textContent?.trim()).toBe("E-Mail erneut senden");
  });
});
