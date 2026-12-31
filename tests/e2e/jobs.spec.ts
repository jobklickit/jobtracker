// Jobs: save by link (checked first, and link only with the worker's fetch), save by hand, the job page, a status
// change, and both on Start.
import { expect, expectAccessible, expectSheetKeyboard, saveByHand, test } from "./fixtures.ts";
import { LISTING_COMPANY, listingTitle, listingUrl } from "./listings.ts";

test("a link is loaded for checking, then saved; the job page shows the listing", async ({ page, account }) => {
  void account;
  await page.goto("/jobs/new");
  await expectAccessible(page);
  await page.getByLabel("Link zur Anzeige").fill(listingUrl("pruefen"));
  await page.getByRole("button", { name: "Übernehmen" }).click();

  // The preview: what the listing says, before anything is saved.
  await expect(page.getByText("Anzeige geladen, prüf kurz die Angaben")).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: listingTitle("pruefen") })).toBeVisible();
  await expect(page.getByText(`${LISTING_COMPANY}, Tübingen, DE`)).toBeVisible();
  await expectAccessible(page);
  await page.getByLabel("Notiz, optional").fill("Über die Website gefunden");
  await page.getByRole("button", { name: "Bewerbung anlegen" }).click();

  await page.waitForURL(/\/jobs\/\d+$/);
  await expect(page.getByText("Bewerbung angelegt")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: listingTitle("pruefen") })).toBeVisible();
  await expect(page.locator("#job-header").getByText(LISTING_COMPANY)).toBeVisible();
  const listing = page.getByRole("region", { name: "Gespeicherte Stellenanzeige" });
  await expect(listing.getByText("Wir suchen dich für unser Plattform-Team.")).toBeVisible();
  await expectAccessible(page);

  // The note given while saving is on the Aufgaben & Notizen tab.
  await page.getByRole("tab", { name: "Aufgaben & Notizen" }).click();
  await expect(page.getByRole("region", { name: "Notizen" }).getByText("Über die Website gefunden")).toBeVisible();
});

test("a link saved as it is is fetched in the background and the page updates by itself", async ({ page, account }) => {
  void account;
  await page.goto("/jobs/new");
  await page.getByLabel("Link zur Anzeige").fill(listingUrl("hintergrund"));
  await page.getByRole("button", { name: "Nur Link speichern" }).click();
  await page.waitForURL(/\/jobs\/\d+$/);
  // The worker fetches and parses the listing; the live update brings the result without a reload.
  await expect(page.getByRole("heading", { level: 1, name: listingTitle("hintergrund") })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.locator("#job-header").getByText(LISTING_COMPANY)).toBeVisible();
  await expect(page.getByRole("link", { name: "Auf jobs.e2e.test öffnen" })).toBeVisible();
});

test("a job saved by hand changes status and shows on Start", async ({ page, account }) => {
  void account;
  const path = await saveByHand(page, {
    title: "Data Engineer (m/w/d)",
    company: "Albwerk AG",
    location: "Reutlingen",
  });
  const status = page.getByRole("region", { name: "Status" });
  await expect(status.getByRole("button", { name: /^Gemerkt seit / })).toBeDisabled();

  await status.getByRole("button", { name: "Als „Beworben“ markieren" }).click();
  await expect(status.getByRole("button", { name: /^Beworben seit / })).toBeDisabled();
  await expect(status.getByRole("button", { name: "Als „Gespräch“ markieren" })).toBeVisible();
  await expectAccessible(page);

  // The status survives a reload (it was saved, not only shown).
  await page.reload();
  await expect(status.getByRole("button", { name: /^Beworben seit / })).toBeDisabled();

  await saveByHand(page, { title: "Platform Engineer (m/w/d)", company: "Neckarwerk Software GmbH" });

  await page.goto("/");
  const list = page.getByRole("region", { name: "Bewerbungen" });
  await expect(list.getByRole("link", { name: /Data Engineer/ })).toHaveAttribute("href", path);
  await expect(list.getByRole("link", { name: /Platform Engineer/ })).toBeVisible();
  await list.getByRole("searchbox", { name: "Bewerbungen durchsuchen" }).fill("Albwerk");
  await expect(list.getByRole("link", { name: /Platform Engineer/ })).toBeHidden();
  await expect(list.getByRole("link", { name: /Data Engineer/ })).toBeVisible();
  await expectAccessible(page);

  // A rejection moves the job to the archive.
  await page.goto(path);
  await page.getByRole("button", { name: "Absage erhalten" }).click();
  await expect(page.getByText(/^Absage am /)).toBeVisible();
  await page.goto("/");
  const archive = page.getByRole("region", { name: "Archiv" });
  await archive.getByRole("button", { name: /^Archiv 1/ }).click();
  await expect(archive.getByRole("link", { name: /Data Engineer/ })).toBeVisible();
  await expectAccessible(page);
});

test("a contact person on the job page", async ({ page, account }) => {
  void account;
  await saveByHand(page, { title: "Data Engineer (m/w/d)", company: "Albwerk AG" });
  const card = page.getByRole("region", { name: "Ansprechperson" });
  const add = card.getByRole("button", { name: "Person hinzufügen" });
  await add.click();
  const sheet = page.getByRole("dialog", { name: "Person hinzufügen" });
  await expectAccessible(page);
  await expectSheetKeyboard(page, sheet, add);

  await add.click();
  await sheet.getByLabel("Name").fill("Jana Berger");
  await sheet.getByLabel("Funktion").fill("Recruiting");
  await sheet.getByLabel("E-Mail").fill("jana.berger@example.com");
  await sheet.getByRole("button", { name: "Speichern" }).click();
  await expect(sheet).toBeHidden();
  await expect(card.getByRole("button", { name: /Jana Berger/ })).toBeVisible();
  await expect(card.getByText("Recruiting")).toBeVisible();
  await page.reload();
  await expect(card.getByRole("link", { name: "jana.berger@example.com" })).toBeVisible();
});
