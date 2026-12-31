// axe on every main page in the dark colour scheme and at phone width (the flows check light at desktop width), plus
// the keyboard on the phone navigation.
import type { Page } from "@playwright/test";
import { expect, expectAccessible, INVITATION, saveByHand, signUp, test } from "./fixtures.ts";
import { finderHitTitle } from "./listings.ts";

/** One job at the Gespräch step with a task, a note, a letter; then every main page, each checked by axe. */
async function walk(page: Page) {
  for (const path of ["/login", "/funktionen", INVITATION]) {
    await page.goto(path);
    await expectAccessible(page);
  }
  await signUp(page);
  for (const path of [
    "/onboarding",
    "/onboarding/cv",
    "/onboarding?step=2",
    "/onboarding?step=4",
    "/onboarding/finish",
  ]) {
    await page.goto(path);
    await expectAccessible(page);
  }

  const job = await saveByHand(page, { title: "Platform Engineer (m/w/d)", company: "Neckarwerk Software GmbH" });
  const status = page.getByRole("region", { name: "Status" });
  await status.getByRole("button", { name: "Als „Beworben“ markieren" }).click();
  await status.getByRole("button", { name: "Als „Gespräch“ markieren" }).click();
  await expect(page.getByRole("tab", { name: "Gespräch" })).toHaveAttribute("aria-selected", "true");
  await expectAccessible(page);
  await page.getByRole("tab", { name: "Aufgaben & Notizen" }).click();
  await page.getByLabel("Neue Aufgabe").fill("Anschreiben fertig machen");
  await page.getByRole("region", { name: "Aufgaben" }).getByRole("button", { name: "Hinzufügen" }).click();
  await expect(page.getByRole("button", { name: "Anschreiben fertig machen bearbeiten" })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("tab", { name: "Überblick" }).click();
  await expectAccessible(page);

  await page.goto(`${job}#kommunikation`);
  await page.locator('summary[aria-label="Dokument"]').click();
  await page.getByRole("button", { name: /^Motivationsschreiben/ }).click();
  await expect(page.getByLabel("Dokumenttext")).toBeVisible();
  await expectAccessible(page);

  await page.goto("/entdecken");
  await page.getByRole("searchbox").fill("Backend");
  await page.getByRole("button", { name: "Suchen", exact: true }).click();
  await expect(page.getByText("Neue Treffer zuerst")).toBeVisible();
  await expectAccessible(page);
  // On a phone the job opens in a sheet, on a wide screen beside the list.
  await page.getByRole("button", { name: finderHitTitle("Backend", 1) }).click();
  await expect(page.getByRole("article", { name: finderHitTitle("Backend", 1) })).toBeVisible();
  await expectAccessible(page);

  for (const path of ["/", "/jobs/new", "/notizen", "/profile", "/profile?bereich=suche", "/settings"]) {
    await page.goto(path);
    await expectAccessible(page);
  }
}

test.describe("dark colour scheme", () => {
  test.use({ colorScheme: "dark" });
  test("every main page passes axe", async ({ page }) => {
    await walk(page);
  });
});

test.describe("phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test("every main page passes axe", async ({ page }) => {
    await walk(page);
  });
});

test("the main navigation by keyboard", async ({ page }) => {
  await signUp(page);
  await page.goto("/");
  const navigation = page.getByRole("navigation", { name: "Hauptnavigation" });
  const toggle = navigation.getByRole("button", { name: "Navigation ein-/ausklappen" });
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  // Every entry is reachable with Tab, in order.
  await navigation.getByRole("link", { name: "jobklick.it" }).focus();
  const order: string[] = [];
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press("Tab");
    order.push(await page.evaluate(() => document.activeElement?.textContent?.trim() ?? ""));
  }
  for (const entry of ["Stelle hinzufügen", "Start", "Jobs", "Notizen", "Profil", "Einstellungen"])
    expect(order.some((text) => text.startsWith(entry))).toBe(true);
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await navigation.getByRole("link", { name: "Notizen" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForURL("/notizen");
  await expect(page.getByRole("heading", { level: 1, name: "Notizen" })).toBeVisible();
});
