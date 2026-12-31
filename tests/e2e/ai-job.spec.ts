// Real AI (project "ai"): a job saved from a link is analysed without a click. The page fills in by live updates:
// "Das Wichtigste", "Über <Firma>" and the Passung against the profile's skills. One account, one job; the calls are
// the automatic ones (requirements, digest, company brief, Profil-Abgleich, wishes). Structure only, never wording.
import { NO_AI_KEY, E2E } from "./settings.ts";
import { addSkills, AI_WAIT, expect, expectAccessible, saveListing, test } from "./fixtures.ts";
import { LISTING_COMPANY, listingTitle, listingUrl } from "./listings.ts";

test.skip(!E2E.ai, NO_AI_KEY);

test("a saved job is analysed by itself and the page updates live", async ({ page, account }) => {
  void account;
  await test.step("a profile to match against, then the listing saved", async () => {
    await addSkills(page, ["TypeScript", "PostgreSQL"]);
    // The job page opens before any AI result exists; everything below arrives by live updates.
    await saveListing(page, listingUrl("ki-analyse"), listingTitle("ki-analyse"));
  });

  await test.step("Das Wichtigste: the role as bullets, marked as the AI's", async () => {
    const glance = page.locator("#glance");
    await expect(glance.getByRole("heading", { name: "Das Wichtigste" })).toBeVisible();
    await expect(glance.locator(".glance-text li").first()).toBeVisible(AI_WAIT);
    await expect(glance.getByTitle("Zusammenfassung von der KI")).toBeVisible();
  });

  await test.step("the Passung: a ring with the count, a verdict and one row per requirement", async () => {
    const passung = page.locator("#passung");
    await expect(passung.getByRole("img", { name: /^Passung \d+ von \d+/ })).toBeVisible(AI_WAIT);
    await expect(passung.getByRole("heading", { level: 2 })).toHaveText(
      /^(Passt gut|Könnte passen|Eher schwierig, aber machbar)$/,
    );
    await expect(passung.locator(".fit-count")).toHaveText(/^\d+ erfüllt/);
    await expect(passung.locator(".req-state").first()).toHaveText(/^(Erfüllt|Teilweise|Fehlt noch|Optional)$/);
    // The profile's TypeScript meets the ad's TypeScript (a profile match, not the model's judgement).
    await expect(
      passung
        .locator("details.req", { hasText: /TypeScript/i })
        .locator(".req-state")
        .first(),
    ).toHaveText("Erfüllt");
  });

  await test.step("Über <Firma>: the employer from the ad", async () => {
    const company = page.getByRole("region", { name: `Über ${LISTING_COMPANY}` });
    await expect(company.getByTitle("Von der KI aus der Anzeige zusammengefasst")).toBeVisible(AI_WAIT);
    await expect(company.locator(".about")).not.toBeEmpty();
  });

  await expect(page.getByText(/fehlgeschlagen|unvollständig/)).toHaveCount(0);
  await expectAccessible(page);

  await test.step("the results are stored: a reload shows them without new calls", async () => {
    await page.reload();
    await expect(page.locator("#glance .glance-text li").first()).toBeVisible();
    await expect(page.locator("#passung").getByRole("img", { name: /^Passung \d+ von \d+/ })).toBeVisible();
  });
});
