// The Gespräch tab: it appears when the job reaches the interview step; an own question, its answer notes (autosave),
// a question to the company, and the Termin sheet from the keyboard.
import { expect, expectAccessible, expectSheetKeyboard, saveByHand, test } from "./fixtures.ts";

test("the Gespräch tab: a question with an answer, and a question to the company", async ({ page, account }) => {
  void account;
  const path = await saveByHand(page, { title: "Platform Engineer (m/w/d)", company: "Neckarwerk Software GmbH" });
  await expect(page.getByRole("tab", { name: "Gespräch" })).toHaveCount(0);
  const status = page.getByRole("region", { name: "Status" });
  await status.getByRole("button", { name: "Als „Beworben“ markieren" }).click();
  await status.getByRole("button", { name: "Als „Gespräch“ markieren" }).click();

  // Reaching the step switches to the new tab.
  const tab = page.getByRole("tab", { name: "Gespräch" });
  await expect(tab).toHaveAttribute("aria-selected", "true");
  const panel = page.getByRole("tabpanel", { name: "Gespräch" });
  await expect(panel.getByRole("region", { name: "Termin" })).toBeVisible();
  await expectAccessible(page);

  const asked = panel.getByRole("region", { name: "Was sie wahrscheinlich fragen" });
  await asked.getByRole("textbox", { name: "Eigene Frage", exact: true }).fill("Warum möchtest du zu uns?");
  await asked.getByRole("textbox", { name: "Eigene Frage", exact: true }).press("Enter");
  await expect(asked.getByText("0 von 1 vorbereitet.", { exact: false })).toBeVisible();
  await asked.getByText("Warum möchtest du zu uns?", { exact: true }).click();
  const answer = asked.getByLabel("Deine Stichpunkte zu Warum möchtest du zu uns?");
  await answer.fill("Das Plattform-Team und TypeScript.");
  await expect(asked.getByRole("status").filter({ hasText: "Gespeichert" })).toBeVisible();
  await asked.getByRole("button", { name: "Als vorbereitet markieren" }).click();
  await expect(asked.getByText("1 von 1 vorbereitet.", { exact: false })).toBeVisible();
  await expectAccessible(page);

  const ours = panel.getByRole("region", { name: "Deine Fragen an Neckarwerk Software GmbH" });
  await ours.getByRole("textbox", { name: "Eigene Frage an Neckarwerk Software GmbH" }).fill("Wie arbeitet das Team?");
  await ours.getByRole("textbox", { name: "Eigene Frage an Neckarwerk Software GmbH" }).press("Enter");
  await expect(ours.getByText("1 Frage für das Ende des Gesprächs.")).toBeVisible();

  // After a reload: the tab, the question and its answer are still there.
  await page.goto(path);
  await expect(tab).toBeVisible();
  await tab.click();
  await asked.getByText("Warum möchtest du zu uns?", { exact: true }).click();
  await expect(answer).toHaveValue("Das Plattform-Team und TypeScript.");
  await expect(ours.getByText("Wie arbeitet das Team?", { exact: true })).toBeVisible();

  // The Termin sheet keeps the keyboard and Escape closes it.
  const termin = panel.getByRole("region", { name: "Termin" }).getByRole("button", { name: "Termin eintragen" });
  await termin.click();
  await expectAccessible(page);
  await expectSheetKeyboard(page, page.getByRole("dialog"), termin);
});
