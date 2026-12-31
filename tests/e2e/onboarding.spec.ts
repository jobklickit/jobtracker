// A new user: registration, then onboarding to the end with a CV, then sign out and in.
import { cvPdf, expect, expectAccessible, INVITATION, newEmail, PASSWORD, test } from "./fixtures.ts";

test("a new user registers and completes onboarding with a CV", async ({ page }) => {
  const email = newEmail();

  // Without an invitation link there is no registration.
  await page.goto("/register");
  await page.waitForURL("/login");
  await expect(page.getByText("Ein Konto kannst du nur mit einem Einladungslink anlegen.")).toBeVisible();

  await page.goto(INVITATION);
  await page.waitForURL("/register");
  await expectAccessible(page);
  await page.getByLabel("E-Mail").fill(email);
  await page.getByLabel("Passwort", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Passwort wiederholen").fill(PASSWORD);
  await page.locator("label", { hasText: "Ich bin mindestens 18 Jahre alt" }).click();
  await page.getByRole("button", { name: "Konto erstellen" }).click();

  // 1 of 5: the name.
  await page.waitForURL("/onboarding");
  await expect(page.getByText("Schritt 1 von 5: Name")).toBeVisible();
  await expectAccessible(page);
  await page.getByLabel("Vorname").fill("Alex");
  await page.getByRole("button", { name: "Weiter" }).click();

  // 2 of 5: the CV. Without AI it is stored, not read; "Weiter" goes on with the saved file.
  await page.waitForURL("/onboarding/cv");
  await expect(page.getByText("Schritt 2 von 5: Lebenslauf")).toBeVisible();
  await expectAccessible(page);
  await page.locator('input[type="file"]').setInputFiles(cvPdf());
  await page.getByRole("button", { name: "Hochladen" }).click();
  await expect(page.getByRole("link", { name: "lebenslauf.pdf" })).toBeVisible();
  // Reading needs AI, which the run has none of: the file is kept and the step can be left.
  await expect(page.getByText(/^Lebenslauf gespeichert\..*Du kannst ohne Einlesen fortfahren\.$/)).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Weiter" }).click();

  // 3 of 5: what the user looks for.
  await page.waitForURL("/onboarding?step=2");
  await expect(page.getByText("Schritt 3 von 5: Was du suchst")).toBeVisible();
  await expectAccessible(page);
  await page.locator("label", { hasText: "Festanstellung" }).click();
  await page.locator("label", { hasText: "Informatik" }).click();
  await expect(page.getByRole("checkbox", { name: "Festanstellung" })).toBeChecked();
  await page.getByRole("button", { name: "Weiter" }).click();

  // 4 of 5: where, and what not (no Wohnort: it would be geocoded).
  await page.waitForURL("/onboarding?step=4");
  await expectAccessible(page);
  await page.locator("label", { hasText: "Zeitarbeit" }).click();
  await page.getByRole("button", { name: "Einrichtung abschließen" }).click();

  // 5 of 5: done; the preview shows what was chosen.
  await page.waitForURL("/onboarding/finish");
  await expect(page.getByRole("heading", { level: 1, name: "Startklar, Alex!" })).toBeVisible();
  const preview = page.getByRole("complementary", { name: "So sehen wir dich" });
  await expect(preview.getByRole("definition")).toHaveText([
    "Hochgeladen",
    "Festanstellung",
    "Informatik",
    "noch offen",
    "Zeitarbeit",
  ]);
  await expectAccessible(page);
  await page.getByRole("button", { name: "Zum Start" }).click();

  await page.waitForURL("/");
  await expect(page.getByText("Dein Profil ist eingerichtet. Viel Erfolg bei deinen Bewerbungen!")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Alex");
  await expectAccessible(page);

  // The setup is finished: /onboarding now leads to the profile.
  await page.goto("/onboarding");
  await page.waitForURL("/profile");

  // Sign out and in again.
  await page.goto("/settings");
  await page.getByRole("button", { name: "Abmelden" }).click();
  await page.waitForURL("/login");
  await expect(page.getByText("Du bist abgemeldet.")).toBeVisible();
  await expectAccessible(page);
  await page.getByLabel("E-Mail").fill(email);
  await page.getByLabel("Passwort").fill(PASSWORD);
  await page.getByRole("button", { name: "Anmelden" }).click();
  await page.waitForURL("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Alex");
});

test("a wrong password is refused on the login page", async ({ page, account }) => {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("E-Mail").fill(account);
  await page.getByLabel("Passwort").fill("falsch-falsch-falsch");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
  await expectAccessible(page);
});
