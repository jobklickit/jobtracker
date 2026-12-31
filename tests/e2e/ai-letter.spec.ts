// Real AI (project "ai"): the cover letter's first draft from "Entwurf schreiben" in the documents editor. Automatic
// AI is off, so the only call is the draft (CoverLetter). Checks the editor's states, never the model's wording.
import { NO_AI_KEY, E2E } from "./settings.ts";
import { addSkills, AI_WAIT, automaticAiOff, expect, expectAccessible, saveListing, test } from "./fixtures.ts";
import { listingTitle, listingUrl } from "./listings.ts";

test.skip(!E2E.ai, NO_AI_KEY);

test("a cover letter drafted by the AI, saved and kept", async ({ page, account }) => {
  void account;
  await automaticAiOff(page);
  await addSkills(page, ["TypeScript", "PostgreSQL"]);
  await saveListing(page, listingUrl("ki-brief"), listingTitle("ki-brief"));

  await page.getByRole("link", { name: "Anschreiben schreiben" }).click();
  await page.locator('summary[aria-label="Dokument"]').click();
  await page.getByRole("button", { name: /^Motivationsschreiben/ }).click();
  await expect(page).toHaveURL(/\?doc=\d+#kommunikation$/);
  const editor = page.getByRole("region", { name: "Dokument bearbeiten" });
  const text = editor.getByLabel("Dokumenttext");
  await expect(text).toHaveValue("");

  await test.step("Entwurf schreiben fills the empty letter", async () => {
    await expect(
      page.getByText("Beginne mit einer Vorlage oder lass dir einen ersten Entwurf schreiben."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Entwurf schreiben" }).click();
    await expect(page.getByText("Wird verarbeitet …")).toBeVisible();
    await expect(text).not.toHaveValue("", AI_WAIT);
    await expect(page.getByText(/^Gespeichert, \d+ von ca\. \d+ Wörtern$/)).toBeVisible();
  });

  await test.step("a letter: several paragraphs, long enough, no placeholder left", async () => {
    const draft = await text.inputValue();
    expect(draft.split(/\n\s*\n/).filter((part) => part.trim()).length).toBeGreaterThanOrEqual(3);
    expect(draft.split(/\s+/).length).toBeGreaterThan(80);
    expect(draft).not.toMatch(/\{[a-z_]+\}/); // no template placeholder left
    // With text, the AI's other tools offer themselves: rewrite in the menu, paragraph help below the sheet.
    await page.locator('summary[aria-label="Weitere Dokumentaktionen"]').click();
    await expect(page.getByRole("button", { name: "Mit KI umschreiben" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expectAccessible(page);
  });

  await test.step("the draft is stored: a reload shows it", async () => {
    const draft = await text.inputValue();
    await page.reload();
    await expect(text).toHaveValue(draft);
  });
});
