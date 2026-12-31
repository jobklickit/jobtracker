// Real AI (project "ai"): onboarding reads the uploaded CV and the review offers what it found; the profile keeps it.
// One account, one model call (CVFields). Checks what was recognised, never the model's wording.
import { NO_AI_KEY, E2E } from "./settings.ts";
import { AI_WAIT, cvPdf, expect, expectAccessible, test } from "./fixtures.ts";

test.skip(!E2E.ai, NO_AI_KEY);

test("onboarding reads the CV with AI and the review fills the profile", async ({ page, account }) => {
  void account;
  await page.goto("/onboarding");
  await page.getByLabel("Vorname").fill("Alex");
  await page.getByRole("button", { name: "Weiter" }).click();

  await test.step("the upload is read in the background; the page moves on to the review by itself", async () => {
    await page.waitForURL("/onboarding/cv");
    await expect(page.getByText("Beim Einlesen geht der Text an deinen eingerichteten KI-Anbieter.")).toBeVisible();
    await page.locator('input[type="file"]').setInputFiles(cvPdf());
    await page.getByRole("button", { name: "Hochladen und einlesen" }).click();
    await expect(page.getByText(/Dein Lebenslauf wird eingelesen/)).toBeVisible();
    await page.waitForURL("/onboarding/review", AI_WAIT);
  });

  await test.step("the review shows what was recognised, the fields filled from the CV", async () => {
    const found = page.locator(".found");
    await expect(found.getByText("Erkannt")).toBeVisible();
    // The CV's degree and its latest job, one line each (a skills line only when the model lists skills apart).
    await expect(found.getByText(/Informatik/)).toBeVisible();
    await expect(found.getByText(/^Zuletzt .*Backend/)).toBeVisible();
    await expectAccessible(page);

    await page.getByText("Angaben bearbeiten").click();
    await expect(page.getByLabel("Nachname")).toHaveValue(/Muster/);
    await page.getByRole("button", { name: "Weiter" }).click();
    await page.waitForURL(/\/onboarding\?step=2/);
  });

  await test.step("the rest of the setup, then the profile keeps the CV's facts", async () => {
    await page.locator("label", { hasText: "Festanstellung" }).click();
    await page.getByRole("button", { name: "Weiter" }).click();
    await page.waitForURL("/onboarding?step=4");
    await page.getByRole("button", { name: "Einrichtung abschließen" }).click();
    await page.waitForURL("/onboarding/finish");
    await expect(page.getByRole("heading", { level: 1, name: "Startklar, Alex!" })).toBeVisible();

    await page.goto("/profile");
    await expect(page.getByRole("region", { name: "Persönliche Angaben" }).getByText(/Alex Muster/)).toBeVisible();
    await expect(page.getByText("Neckarwerk Software GmbH").first()).toBeVisible();
    await expect(page.getByText(/Universität Tübingen/).first()).toBeVisible();
  });
});
