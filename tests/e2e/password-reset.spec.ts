// "Passwort vergessen?" and the address confirmation, end to end: the mails go to the run's outbox file
// (E2E_MAIL_OUTBOX, written by the worker), the flows open the links in them.
import { existsSync, readFileSync } from "node:fs";
import { E2E } from "./settings.ts";
import { expect, expectAccessible, newEmail, PASSWORD, signUp, test } from "./fixtures.ts";

const NEW_PASSWORD = "Wolkenkratzer-73y";

interface Mail {
  to: string;
  subject: string;
  text: string;
}

function mailsTo(address: string): Mail[] {
  if (!existsSync(E2E.mailOutbox)) return [];
  return readFileSync(E2E.mailOutbox, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Mail)
    .filter((mail) => mail.to === address);
}

/** Waits until `count` mails with `subject` reached `address` (the worker sends them) and returns the newest link. */
async function linkIn(address: string, subject: string, path: string, count = 1): Promise<string> {
  await expect
    .poll(() => mailsTo(address).filter((mail) => mail.subject.startsWith(subject)).length, { timeout: 20_000 })
    .toBeGreaterThanOrEqual(count);
  const mail = mailsTo(address)
    .filter((sent) => sent.subject.startsWith(subject))
    .at(-1)!;
  const link = new RegExp(`${E2E.baseUrl}/${path}/\\S+`).exec(mail.text)?.[0];
  expect(link, mail.text).toBeTruthy();
  return new URL(link!).pathname;
}

test("forgot password: the mail's link sets a new password, then sign in with it", async ({ page }) => {
  const email = await signUp(page);
  await page.context().clearCookies();

  await page.goto("/login");
  await page.getByRole("link", { name: "Passwort vergessen?" }).click();
  await page.waitForURL("/forgot-password");
  await expectAccessible(page);
  const answer = "Wenn es ein Konto mit dieser Adresse gibt, haben wir dir eine E-Mail geschickt.";
  // An unknown address gets the same answer.
  await page.getByLabel("E-Mail").fill(newEmail());
  await page.getByRole("button", { name: "Link senden" }).click();
  await expect(page.getByText(answer)).toBeVisible();
  await page.getByLabel("E-Mail").fill(email);
  await page.getByRole("button", { name: "Link senden" }).click();
  await expect(page.getByText(answer)).toBeVisible();

  const link = await linkIn(email, "Neues Passwort", "reset-password");
  await page.goto(link);
  await expect(page.getByRole("heading", { level: 1, name: "Neues Passwort" })).toBeVisible();
  await expectAccessible(page);
  await page.getByLabel("Neues Passwort", { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel("Neues Passwort wiederholen").fill("etwas-anderes-42");
  await page.getByRole("button", { name: "Passwort speichern" }).click();
  await expect(page.getByText("Die beiden Passwörter sind nicht identisch.")).toBeVisible();
  await page.getByLabel("Neues Passwort", { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel("Neues Passwort wiederholen").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Passwort speichern" }).click();

  await page.waitForURL("/login");
  await expect(page.getByText("Dein Passwort ist geändert. Melde dich jetzt mit dem neuen Passwort an.")).toBeVisible();
  await page.getByLabel("E-Mail").fill(email);
  await page.getByLabel("Passwort").fill(PASSWORD);
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("E-Mail oder Passwort stimmt nicht.")).toBeVisible();
  await page.getByLabel("Passwort").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Anmelden" }).click();
  await page.waitForURL("/onboarding");

  // The link works once.
  await page.goto(link);
  await expect(page.getByRole("heading", { level: 1, name: "Link abgelaufen" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Neuen Link anfordern" })).toHaveAttribute("href", "/forgot-password");
});

test("the sign-up mail confirms the address; until then the app offers to send it again", async ({ page }) => {
  const email = await signUp(page);
  await page.goto("/settings");
  const notice = page.getByText("Bitte bestätige deine E-Mail-Adresse mit dem Link, den wir dir geschickt haben.");
  await expect(notice).toBeVisible();
  await expectAccessible(page);
  await linkIn(email, "Bestätige deine E-Mail-Adresse", "verify-email");

  await page.getByRole("button", { name: "E-Mail erneut senden" }).click();
  await page.waitForURL("/settings");
  await expect(page.getByText("Deine Bestätigungs-E-Mail ist für den Versand vorgemerkt.")).toBeVisible();
  const link = await linkIn(email, "Bestätige deine E-Mail-Adresse", "verify-email", 2);

  await page.goto(link);
  await expect(page.getByRole("heading", { level: 1, name: "E-Mail-Adresse bestätigt" })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("link", { name: "Weiter zu jobklick.it" }).click();
  await page.goto("/settings");
  await expect(page.getByRole("heading", { level: 1, name: "Einstellungen" })).toBeVisible();
  await expect(notice).toBeHidden();
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("asking for a link, setting the password and sending the confirmation again are plain form posts", async ({
    page,
  }) => {
    const email = await signUp(page);
    // The sign-up mail first (while it waits in the queue, a resend adds no second one).
    await linkIn(email, "Bestätige deine E-Mail-Adresse", "verify-email");
    await page.goto("/settings");
    await page.getByRole("button", { name: "E-Mail erneut senden" }).click();
    await page.waitForURL("/settings");
    await linkIn(email, "Bestätige deine E-Mail-Adresse", "verify-email", 2);
    await page.context().clearCookies();

    await page.goto("/forgot-password");
    await page.getByLabel("E-Mail").fill(email);
    await page.getByRole("button", { name: "Link senden" }).click();
    await expect(page.getByText("Wenn es ein Konto mit dieser Adresse gibt")).toBeVisible();
    await page.goto(await linkIn(email, "Neues Passwort", "reset-password"));
    await page.getByLabel("Neues Passwort", { exact: true }).fill(NEW_PASSWORD);
    await page.getByLabel("Neues Passwort wiederholen").fill(NEW_PASSWORD);
    await page.getByRole("button", { name: "Passwort speichern" }).click();
    await page.waitForURL("/login");
    await page.getByLabel("E-Mail").fill(email);
    await page.getByLabel("Passwort").fill(NEW_PASSWORD);
    await page.getByRole("button", { name: "Anmelden" }).click();
    await page.waitForURL("/onboarding");
  });
});
