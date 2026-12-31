// The colour theme: `localStorage["theme"]` holds "light" or "dark"; without it the system setting applies. The
// pre-paint script in src/app.html applies the stored choice before the first frame. ThemeToggle and the settings'
// Darstellung choice change it through `setTheme` and hear each other through the `themechange` window event.

export type ThemeChoice = "light" | "dark" | "system";

export const THEME_KEY = "theme";
export const THEME_EVENT = "themechange";

/** Whether the page is dark now: the stored choice, else the system setting. */
export function isDark(): boolean {
  const theme = document.documentElement.dataset.theme;
  if (theme) return theme === "dark";
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/** Applies and remembers a theme; "system" forgets the choice. */
export function setTheme(choice: ThemeChoice) {
  const root = document.documentElement;
  if (choice === "system") delete root.dataset.theme;
  else root.dataset.theme = choice;
  try {
    if (choice === "system") window.localStorage.removeItem(THEME_KEY);
    else window.localStorage.setItem(THEME_KEY, choice);
  } catch {
    // storage blocked: the choice lasts for this page
  }
  window.dispatchEvent(new Event(THEME_EVENT));
}
