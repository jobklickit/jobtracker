// Without JavaScript: registration, the first onboarding step, a job by hand, a status change and signing out are
// plain form posts and redirects.
import { expect, INVITATION, newEmail, PASSWORD, test } from "./fixtures.ts";

test.use({ javaScriptEnabled: false });

test("register, save a job and change its status with plain form posts", async ({ page }) => {
  await page.goto(INVITATION);
  await page.getByLabel("E-Mail").fill(newEmail());
  await page.getByLabel("Passwort", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Passwort wiederholen").fill(PASSWORD);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Konto erstellen" }).click();
  await page.waitForURL("/onboarding");

  await page.getByLabel("Vorname").fill("Nora");
  await page.getByRole("button", { name: "Weiter" }).click();
  await page.waitForURL("/onboarding/cv");

  await page.goto("/jobs/new?step=form");
  const form = page.getByRole("tabpanel", { name: "Von Hand" });
  await form.getByLabel("Stelle", { exact: true }).fill("Data Engineer (m/w/d)");
  await form.getByLabel("Firma").fill("Albwerk AG");
  await form.getByRole("button", { name: "Bewerbung anlegen" }).click();
  await page.waitForURL(/\/jobs\/\d+$/);
  await expect(page.getByRole("heading", { level: 1, name: "Data Engineer (m/w/d)" })).toBeVisible();

  const status = page.getByRole("region", { name: "Status" });
  await status.getByRole("button", { name: "Als „Beworben“ markieren" }).click();
  await expect(status.getByRole("button", { name: /^Beworben seit / })).toBeDisabled();

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Nora");
  await expect(page.getByRole("link", { name: /Data Engineer/ })).toBeVisible();

  await page.goto("/settings");
  await page.getByRole("button", { name: "Abmelden" }).click();
  await page.waitForURL("/login");
  await expect(page.getByText("Du bist abgemeldet.")).toBeVisible();
});
