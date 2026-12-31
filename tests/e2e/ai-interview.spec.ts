// Real AI (project "ai"): the Gespräch tab's "Vorschläge holen": the worker asks the AI for likely questions and the
// page shows them by live update; one is taken into the list. Automatic AI is off, so the only call is the
// preparation (InterviewPrep). Checks the states, never the wording.
import { NO_AI_KEY, E2E } from "./settings.ts";
import { addSkills, AI_WAIT, automaticAiOff, expect, expectAccessible, saveListing, test } from "./fixtures.ts";
import { listingTitle, listingUrl } from "./listings.ts";

test.skip(!E2E.ai, NO_AI_KEY);

test("interview questions suggested by the AI, one taken into the list", async ({ page, account }) => {
  void account;
  await automaticAiOff(page);
  await addSkills(page, ["TypeScript", "PostgreSQL"]);
  await saveListing(page, listingUrl("ki-gespraech"), listingTitle("ki-gespraech"));
  const status = page.getByRole("region", { name: "Status" });
  await status.getByRole("button", { name: "Als „Beworben“ markieren" }).click();
  await status.getByRole("button", { name: "Als „Gespräch“ markieren" }).click();
  const panel = page.getByRole("tabpanel", { name: "Gespräch" });
  const asked = panel.getByRole("region", { name: "Was sie wahrscheinlich fragen" });
  await expect(asked).toBeVisible();

  await test.step("Vorschläge holen: suggestions arrive by live update", async () => {
    await asked.getByRole("button", { name: "Vorschläge holen" }).click();
    const suggestion = asked.getByRole("button", { name: /^Frage übernehmen: ./ });
    await expect(suggestion.first()).toBeVisible(AI_WAIT);
    // At most three are offered at a time; the button now asks for more.
    expect(await suggestion.count()).toBeLessThanOrEqual(3);
    await expect(asked.getByRole("button", { name: "Mehr vorschlagen" })).toBeEnabled();
    await expectAccessible(page);
  });

  await test.step("a suggestion taken is a question of the list, also after a reload", async () => {
    const first = asked.getByRole("button", { name: /^Frage übernehmen: ./ }).first();
    const prompt = ((await first.getAttribute("aria-label")) ?? "").replace("Frage übernehmen: ", "");
    await first.click();
    // Taken, it is a row of its own (its summary also says it came from the AI), no longer a suggestion.
    const taken = asked.locator("summary", { hasText: prompt });
    await expect(asked.getByText("0 von 1 vorbereitet.", { exact: false })).toBeVisible();
    await expect(taken).toContainText("von der KI vorgeschlagen");
    await expect(asked.getByRole("button", { name: `Frage übernehmen: ${prompt}` })).toHaveCount(0);
    await page.reload();
    await page.getByRole("tab", { name: "Gespräch" }).click();
    await expect(taken).toBeVisible();
  });
});
