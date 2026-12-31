// Documents: a cover letter from "+ Dokument", typed text saved by autosave, and its PDF (typst on PATH).
import { readFileSync } from "node:fs";
import { expect, expectAccessible, saveByHand, test } from "./fixtures.ts";

test("a cover letter autosaves and downloads as PDF", async ({ page, account }) => {
  void account;
  const path = await saveByHand(page, {
    title: "Data Engineer (m/w/d)",
    company: "Albwerk AG",
    location: "Reutlingen",
  });
  await page.getByRole("link", { name: "Anschreiben schreiben" }).click();
  await expect(page).toHaveURL(/#kommunikation$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Unterlagen: Albwerk AG, Data Engineer (m/w/d)" }),
  ).toBeAttached();
  await expectAccessible(page);

  // "+ Dokument" is a menu: Enter opens it, Escape closes it and gives focus back to its trigger.
  const add = page.locator('summary[aria-label="Dokument"]');
  await add.focus();
  await page.keyboard.press("Enter");
  await expect(add).toHaveAttribute("aria-expanded", "true");
  const letter = page.getByRole("button", { name: /^Motivationsschreiben/ });
  await expect(letter).toBeVisible();
  await expectAccessible(page);
  await page.keyboard.press("Escape");
  await expect(letter).toBeHidden();
  await expect(add).toBeFocused();

  await add.click();
  await letter.click();
  await expect(page).toHaveURL(/\?doc=\d+#kommunikation$/);
  const editor = page.getByRole("region", { name: "Dokument bearbeiten" });
  await expect(editor.getByLabel("Betreff")).toHaveValue("Bewerbung als Data Engineer (m/w/d)");
  await expectAccessible(page);

  const body = "Sehr geehrte Damen und Herren,\n\nich bewerbe mich als Data Engineer bei der Albwerk AG.";
  await editor.getByLabel("Dokumenttext").fill(body);
  // Autosave: no button; the status line reports the saved word count.
  await expect(page.getByText(/^Gespeichert, 15 von ca\. 300 Wörtern$/)).toBeVisible();
  await page.reload();
  await expect(editor.getByLabel("Dokumenttext")).toHaveValue(body);

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "PDF herunterladen" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("Anschreiben Albwerk AG.pdf");
  const pdf = readFileSync(await download.path());
  expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  expect(pdf.length).toBeGreaterThan(5_000);

  // Back to the job: the letter is listed under Unterlagen.
  await page.goto(path);
  await expect(page.getByRole("region", { name: "Unterlagen" }).getByText("Motivationsschreiben")).toBeVisible();
});
