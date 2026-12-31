// What the flows share: a fresh account per test, saving a job by hand, the axe check and the sheet keyboard check,
// and the wait for a real model.
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, type Locator, type Page } from "@playwright/test";
import { INVITATION } from "./settings.ts";

export { expect, INVITATION };

export const PASSWORD = "Sonnenblume-42x";

export const newEmail = () => `e2e-${randomUUID().slice(0, 12)}@example.com`;

/**
 * Signs up through the invitation link and the registration form's action, posted from the page (the browser keeps
 * the session cookie; it is `Secure`, which Playwright's own request client does not send over http).
 */
export async function signUp(page: Page, email = newEmail()): Promise<string> {
  await page.goto(INVITATION);
  const landed = await page.evaluate(
    async (fields) => {
      // A plain form post (SvelteKit answers `*/*` with the JSON of `use:enhance`).
      const response = await fetch("/register", {
        method: "POST",
        body: new URLSearchParams(fields),
        headers: { accept: "text/html" },
      });
      return response.url;
    },
    { email, password1: PASSWORD, password2: PASSWORD, terms: "on" },
  );
  expect(landed).toContain("/onboarding");
  return email;
}

export const test = base.extend<{ account: string }>({
  /** A new, signed-in account (onboarding not done) for the test. */
  account: async ({ page }, use) => {
    await use(await signUp(page));
  },
});

/** Saves a job through "Von Hand" and returns its page's path. */
export async function saveByHand(page: Page, job: { title: string; company: string; location?: string }) {
  await page.goto("/jobs/new?step=form");
  const form = page.getByRole("tabpanel", { name: "Von Hand" });
  await form.getByLabel("Stelle", { exact: true }).fill(job.title);
  await form.getByLabel("Firma").fill(job.company);
  if (job.location) await form.getByLabel("Ort", { exact: true }).fill(job.location);
  await form.getByRole("button", { name: "Bewerbung anlegen" }).click();
  await page.waitForURL(/\/jobs\/\d+$/);
  await expect(page.getByRole("heading", { level: 1, name: job.title })).toBeVisible();
  return new URL(page.url()).pathname;
}

/**
 * Runs axe-core on the page (or a part of it): every rule axe runs by default (WCAG 2.x A and AA, 2.2 AA and best
 * practices). A failure lists each violation with its first nodes.
 */
export async function expectAccessible(page: Page, include?: string) {
  // Short animations end first: a toast fading in has its final colours only then. Endless ones (spinners) and long
  // timers (a toast's countdown) are left running.
  await page.waitForLoadState("load");
  await page.waitForFunction(() =>
    document.getAnimations().every((animation) => {
      const timing = animation.effect?.getComputedTiming();
      return animation.playState !== "running" || !timing || Number(timing.endTime) > 2_000;
    }),
  );
  let builder = new AxeBuilder({ page });
  if (include) builder = builder.include(include);
  const { violations } = await builder.analyze();
  const report = violations.map(
    (violation) =>
      `${violation.id} (${violation.impact}): ${violation.help}\n` +
      violation.nodes
        .slice(0, 5)
        .map((node) => `    ${node.target.join(" ")}: ${node.failureSummary?.replace(/\s+/g, " ")}`)
        .join("\n"),
  );
  expect(report, `axe on ${page.url()}`).toEqual([]);
}

/**
 * An open sheet (native modal dialog) keeps the keyboard: Tab cycles through its controls (the only stop outside is
 * the browser's own UI, where headless Chrome reports <body>), Escape closes it and focus returns to `trigger`.
 */
export async function expectSheetKeyboard(page: Page, sheet: Locator, trigger: Locator) {
  await expect(sheet).toBeVisible();
  await expect.poll(() => sheet.evaluate((node) => node.contains(document.activeElement))).toBe(true);
  const stops = await sheet.evaluate((node) => node.querySelectorAll("button, input, textarea, select, a").length);
  for (let i = 0; i < stops + 2; i++) {
    await page.keyboard.press("Tab");
    const where = await page.evaluate(() => {
      const active = document.activeElement;
      if (!active || active === document.body) return "browser";
      return active.closest("dialog[open]") ? "sheet" : `outside: ${active.outerHTML.slice(0, 80)}`;
    });
    expect(["sheet", "browser"]).toContain(where);
  }
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(trigger).toBeFocused();
}

let cv: string | undefined;

/** A one-page CV as PDF, rendered once with typst (on PATH, as the app needs it anyway). */
export function cvPdf(): string {
  if (cv) return cv;
  const dir = mkdtempSync(join(tmpdir(), "jk-e2e-cv-"));
  writeFileSync(
    join(dir, "cv.typ"),
    [
      "= Alex Muster",
      "alex\\@example.com · Tübingen",
      "== Berufserfahrung",
      "*Backend-Entwickler*, Neckarwerk Software GmbH, 2020–2025",
      "TypeScript, PostgreSQL, Linux",
      "== Ausbildung",
      "B.Sc. Informatik, Universität Tübingen, 2016–2020",
    ].join("\n\n"),
  );
  const result = spawnSync(process.env.TYPST_BIN ?? "typst", ["compile", "cv.typ", "lebenslauf.pdf"], { cwd: dir });
  if (result.status !== 0) throw new Error(`typst failed: ${result.stderr}`);
  cv = join(dir, "lebenslauf.pdf");
  return cv;
}

/** How long a flow waits for a real model's answer (one call, sometimes a chain of them). */
export const AI_WAIT = { timeout: 180_000 };

/** Turns off the automatic AI (Einstellungen › KI), so a saved job costs no calls until a button asks for one. */
export async function automaticAiOff(page: Page): Promise<void> {
  await page.goto("/settings");
  await page.getByRole("tab", { name: "KI" }).click();
  const automatic = page.getByRole("region", { name: "Automatisch" });
  for (const name of [
    "Gespeicherte Anzeigen automatisch mit KI auswerten",
    "Stellen automatisch mit deinem Profil abgleichen",
  ]) {
    const control = automatic.getByRole("switch", { name });
    await control.uncheck();
    await expect(control).not.toBeChecked();
  }
  await page.reload();
  await page.getByRole("tab", { name: "KI" }).click();
  await expect(
    automatic.getByRole("switch", { name: "Stellen automatisch mit deinem Profil abgleichen" }),
  ).not.toBeChecked();
}

/** Adds skills on the profile page (a profile the AI can write from). */
export async function addSkills(page: Page, skills: string[]): Promise<void> {
  await page.goto("/profile");
  const region = page.getByRole("region", { name: "Skills und Sprachen" });
  for (const skill of skills) {
    await region.getByRole("textbox", { name: "Skills hinzufügen" }).fill(skill);
    await region.getByRole("button", { name: "Skill hinzufügen" }).click();
    await expect(region.getByText(skill, { exact: true })).toBeVisible();
  }
}

/** Saves a job from a fixture listing link (checked first, then saved) and returns its page's path. */
export async function saveListing(page: Page, url: string, title: string): Promise<string> {
  await page.goto("/jobs/new");
  await page.getByLabel("Link zur Anzeige").fill(url);
  await page.getByRole("button", { name: "Übernehmen" }).click();
  await expect(page.getByRole("heading", { level: 2, name: title })).toBeVisible();
  await page.getByRole("button", { name: "Bewerbung anlegen" }).click();
  await page.waitForURL(/\/jobs\/\d+$/);
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  return new URL(page.url()).pathname;
}
