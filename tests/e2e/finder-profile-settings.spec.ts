// Entdecken (a search in the job database, here the fixture server, and "Merken"), profile edits, and settings:
// colour scheme, a token that works on the API, the data export, account deletion.
import { expect, expectAccessible, expectSheetKeyboard, PASSWORD, test } from "./fixtures.ts";
import { finderHitTitle } from "./listings.ts";

test("Jobs: a search, and a hit kept as a job", async ({ page, account }) => {
  void account;
  await page.goto("/entdecken");
  await expect(page.getByRole("heading", { level: 2, name: "Gerade keine Vorschläge" })).toBeVisible();
  await expectAccessible(page);

  // Without AI the words are searched as they are.
  await page.getByRole("searchbox", { name: "Was möchtest du machen?" }).fill("Backend");
  await page.getByRole("button", { name: "Suchen", exact: true }).click();
  await expect(page.getByRole("main").getByText("3 Treffer, 3 neu zum Auswählen.")).toBeAttached();
  const card = page.getByRole("article", { name: finderHitTitle("Backend", 1) });
  await expect(card).toBeVisible();
  await expectAccessible(page);

  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await expectAccessible(page);
  await page.keyboard.press("Escape");

  await card.getByRole("button", { name: "Merken" }).click();
  await expect(page.getByText("Gemerkt. Liegt jetzt in deinen Bewerbungen.")).toBeVisible();
  await expect(page.getByRole("article", { name: finderHitTitle("Backend", 2) })).toBeVisible();
  await page.getByRole("link", { name: "Zur Bewerbung", exact: true }).click();
  await page.waitForURL(/\/jobs\/\d+$/);
  await expect(page.getByRole("heading", { level: 1, name: finderHitTitle("Backend", 1) })).toBeVisible();
});

test("profile: a skill, the personal details in their sheet, the search wishes", async ({ page, account }) => {
  void account;
  await page.goto("/profile");
  await expectAccessible(page);

  const skills = page.getByRole("region", { name: "Skills und Sprachen" });
  await skills.getByRole("textbox", { name: "Skills hinzufügen" }).fill("TypeScript");
  await skills.getByRole("button", { name: "Skill hinzufügen" }).click();
  await expect(skills.getByText("TypeScript", { exact: true })).toBeVisible();

  const details = page.getByRole("region", { name: "Persönliche Angaben" });
  const edit = details.getByRole("button", { name: "Bearbeiten" });
  await edit.click();
  const sheet = page.getByRole("dialog", { name: "Persönliche Angaben" });
  await expectAccessible(page);
  await expectSheetKeyboard(page, sheet, edit);
  await edit.click();
  await sheet.getByLabel("Vorname").fill("Alex");
  await sheet.getByLabel("Nachname").fill("Muster");
  await sheet.getByLabel("Telefon").fill("+49 7071 123456");
  await sheet.getByRole("button", { name: "Speichern" }).click();
  await expect(sheet).toBeHidden();
  await expect(details.getByText("Alex Muster")).toBeVisible();
  await expect(details.getByText("+49 7071 123456")).toBeVisible();

  await page.reload();
  await expect(skills.getByText("TypeScript", { exact: true })).toBeVisible();
  await expect(details.getByText("Alex Muster")).toBeVisible();
  await expectAccessible(page);

  await page.getByRole("navigation", { name: "Profilbereiche" }).getByRole("link", { name: "Suchwünsche" }).click();
  await expect(page).toHaveURL(/bereich=suche/);
  await expectAccessible(page);

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Alex");
});

test("settings: tabs by keyboard, colour scheme, an API token, the export, deleting the account", async ({
  page,
  account,
}) => {
  await page.goto("/settings");
  await expect(page.getByText(account)).toBeVisible();
  await expectAccessible(page);

  // The tab list: arrow keys move between tabs and open them.
  const konto = page.getByRole("tab", { name: "Konto" });
  await konto.focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("tab", { name: "KI" })).toBeFocused();
  await expect(page.getByRole("tabpanel", { name: "KI" })).toBeVisible();
  await expectAccessible(page);
  await page.keyboard.press("End");
  await expect(page.getByRole("tab", { name: "Deine Daten" })).toBeFocused();
  await expect(page).toHaveURL(/#daten$/);
  await page.keyboard.press("Home");
  await expect(konto).toBeFocused();

  // Dark colour scheme, kept across a reload.
  await page.getByRole("group", { name: "Farbschema" }).getByRole("button", { name: "Dunkel" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expectAccessible(page);

  for (const name of ["Erinnerungen und Kalender", "Erweiterung und Zugänge"]) {
    await page.getByRole("tab", { name }).click();
    await expectAccessible(page);
  }

  // An API token (MCP-only is the default), shown once, works on the public API.
  const tokens = page.getByRole("region", { name: "Zugangs-Tokens" });
  await tokens.getByLabel("Name des Tokens").fill("Laptop");
  await tokens.locator('input[name="scope"][value="api"]').check();
  await tokens.getByRole("button", { name: "Token erstellen" }).click();
  const token = await tokens.getByRole("textbox", { name: "Token", exact: true }).inputValue();
  expect(token.length).toBeGreaterThan(20);
  await expect(tokens.getByRole("button", { name: "Token „Laptop“ widerrufen" })).toBeVisible();
  const api = await page.request.get("/api/v1/jobs", { headers: { authorization: `Bearer ${token}` } });
  expect(api.status()).toBe(200);

  await page.getByRole("tab", { name: "Deine Daten" }).click();
  await expectAccessible(page);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "Herunterladen" }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^jobklickit-daten-\d{4}-\d{2}-\d{2}\.zip$/);

  const remove = page.getByRole("region", { name: "Konto löschen" });
  await remove.getByLabel("Passwort zur Bestätigung").fill(PASSWORD);
  page.once("dialog", (dialog) => void dialog.accept());
  await remove.getByRole("button", { name: "Konto endgültig löschen" }).click();
  await page.waitForURL(/\/login/);
  await page.getByLabel("E-Mail").fill(account);
  await page.getByLabel("Passwort").fill(PASSWORD);
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  // The token died with the account.
  const gone = await page.request.get("/api/v1/jobs", { headers: { authorization: `Bearer ${token}` } });
  expect(gone.status()).toBe(401);
});
