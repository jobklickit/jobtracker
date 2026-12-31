// Real AI (project "ai"): the Jobs page turns the user's own words into a search of the job database (here the fixture
// server) with filters the AI recognised. One call (JobQuery). Search agents ("Als Agent speichern") are not
// covered: they live at the external job agent (AGENT_URL), which the e2e run has no stand-in for.
import { NO_AI_KEY, E2E } from "./settings.ts";
import { AI_WAIT, addSkills, expect, expectAccessible, test } from "./fixtures.ts";
import { LISTING_COMPANY } from "./listings.ts";

test.skip(!E2E.ai, NO_AI_KEY);

test("Jobs: the AI builds the search from the user's words", async ({ page, account }) => {
  void account;
  await addSkills(page, ["TypeScript"]);
  await page.goto("/entdecken");
  await page
    .getByRole("searchbox", { name: "Was möchtest du machen?" })
    .fill("Backend-Entwicklung mit TypeScript, gern mit Homeoffice");
  await page.getByRole("button", { name: "Suchen", exact: true }).click();

  // The fixture database answers any search with three hits whose titles carry the words searched for.
  await expect(page.getByRole("main").getByText("3 Treffer, 3 neu zum Auswählen.")).toBeAttached(AI_WAIT);
  // "Erkannte Filter" only shows for a search the AI built (without AI the words are searched as they are).
  await expect(page.getByText("Erkannte Filter")).toBeVisible();
  const card = page.getByRole("article");
  await expect(card.getByRole("heading", { level: 2 })).toHaveText(/ \d \(m\/w\/d\)$/);
  await expect(card.getByText(LISTING_COMPANY)).toBeVisible();
  await expectAccessible(page);
});
