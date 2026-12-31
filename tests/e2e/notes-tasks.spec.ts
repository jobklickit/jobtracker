// Notes and tasks: on the job page's "Aufgaben & Notizen" tab (add, edit in the sheet, tick off) and on Notizen.
import { expect, expectAccessible, expectSheetKeyboard, saveByHand, test } from "./fixtures.ts";

test("a task and a note on the job page", async ({ page, account }) => {
  void account;
  const path = await saveByHand(page, { title: "Werkstudent Backend (m/w/d)", company: "Albwerk AG" });
  // The tabs by keyboard: only the selected tab is a Tab stop; arrows move and select.
  const tab = page.getByRole("tab", { name: "Aufgaben & Notizen" });
  const overview = page.getByRole("tab", { name: "Überblick" });
  await expect(tab).toHaveAttribute("tabindex", "-1");
  await overview.focus();
  await page.keyboard.press("ArrowRight");
  await expect(tab).toBeFocused();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(overview).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("End");
  await expect(tab).toHaveAttribute("aria-selected", "true");
  const panel = page.getByRole("tabpanel", { name: "Aufgaben & Notizen" });
  const tasks = panel.getByRole("region", { name: "Aufgaben" });
  const notes = panel.getByRole("region", { name: "Notizen" });
  await expectAccessible(page);

  await tasks.getByLabel("Neue Aufgabe").fill("Anschreiben fertig machen");
  await tasks.getByRole("button", { name: "Hinzufügen" }).click();
  await expect(tasks.getByText("1 offen")).toBeVisible();
  await expect(tasks.getByRole("button", { name: "Anschreiben fertig machen bearbeiten" })).toBeVisible();

  await notes.getByLabel("Neue Notiz").fill("Gehalt im Gespräch ansprechen");
  await notes.getByRole("button", { name: "Hinzufügen" }).click();
  await expect(notes.getByRole("button", { name: "Notiz bearbeiten: Gehalt im Gespräch ansprechen" })).toBeVisible();
  await expectAccessible(page);

  // The edit sheet: keyboard stays inside, Escape closes it; then a real edit.
  const edit = tasks.getByRole("button", { name: "Anschreiben fertig machen bearbeiten" });
  await edit.click();
  const sheet = page.getByRole("dialog");
  await expectAccessible(page);
  await expectSheetKeyboard(page, sheet, edit);
  await edit.click();
  await sheet.getByLabel("Aufgabe", { exact: true }).fill("Anschreiben an Albwerk schicken");
  await sheet.getByRole("button", { name: "Speichern" }).click();
  await expect(sheet).toBeHidden();
  await expect(tasks.getByRole("button", { name: "Anschreiben an Albwerk schicken bearbeiten" })).toBeVisible();

  // Both survive a reload; then the task is ticked off.
  await page.goto(path);
  await tab.click();
  await expect(notes.getByText("Gehalt im Gespräch ansprechen")).toBeVisible();
  await tasks.getByRole("button", { name: "Anschreiben an Albwerk schicken: erledigen" }).click();
  await expect(tasks.getByText("0 offen")).toBeVisible();
  await expectAccessible(page);
});

test("a note on Notizen", async ({ page, account }) => {
  void account;
  await page.goto("/notizen");
  await expect(page.getByText("Noch keine Notizen. Schreib oben einfach los.")).toBeVisible();
  await expectAccessible(page);
  await page.getByLabel("Neue Notiz").fill("Messe in Stuttgart besuchen #messe");
  await page.getByRole("button", { name: "Speichern" }).click();
  const note = page.getByRole("article", { name: "Messe in Stuttgart besuchen" });
  await expect(note).toBeVisible();
  await expect(note.getByText("#messe")).toBeVisible();
  await page.reload();
  await expect(note).toBeVisible();
  await expectAccessible(page);
});
