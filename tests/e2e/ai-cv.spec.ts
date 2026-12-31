// Real AI (project "ai"): the CV tailored for one job (Unterlagen › Lebenslauf, "Für diese Stelle anpassen").
// Automatic AI is off, so the only call is the tailoring (TailoredCV). Checks the states, never the wording.
import { NO_AI_KEY, E2E } from "./settings.ts";
import { addSkills, AI_WAIT, automaticAiOff, expect, expectAccessible, saveListing, test } from "./fixtures.ts";
import { listingTitle, listingUrl } from "./listings.ts";

test.skip(!E2E.ai, NO_AI_KEY);

test("the CV tailored for a job, its changes listed and switchable", async ({ page, account }) => {
  void account;
  await automaticAiOff(page);
  await addSkills(page, ["Kochen", "TypeScript", "Gitarre", "PostgreSQL", "Linux"]);
  const path = await saveListing(page, listingUrl("ki-lebenslauf"), listingTitle("ki-lebenslauf"));

  await page.goto(`${path}?doc=cv#kommunikation`);
  const panel = page.getByRole("complementary", { name: "Lebenslauf anpassen" });
  await expect(panel.getByRole("heading", { name: "Für diese Stelle anpassen" })).toBeVisible();
  await expectAccessible(page);

  await test.step("the AI weighs the profile for the ad", async () => {
    await panel.getByRole("button", { name: "Für diese Stelle anpassen" }).click();
    await expect(panel.getByRole("heading", { name: "Für diese Stelle angepasst" })).toBeVisible(AI_WAIT);
    await expect(panel.getByRole("button", { name: "Neu anpassen" })).toBeVisible();
  });

  await test.step("its changes are listed, each with a switch that is on (or: nothing to change)", async () => {
    const changes = panel.getByRole("switch");
    if ((await changes.count()) === 0) {
      await expect(panel.getByText("Die KI hat nichts geändert: dein Lebenslauf passt so.")).toBeVisible();
      return;
    }
    await expect(changes.first()).toBeChecked();
    // A change switched off puts the profile's version back, and stays off after a reload.
    await changes.first().uncheck();
    await expect(changes.first()).not.toBeChecked();
    await page.reload();
    await expect(panel.getByRole("switch").first()).not.toBeChecked();
  });
  await expectAccessible(page);
});
