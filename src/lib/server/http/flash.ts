import type { Cookies } from "@sveltejs/kit";

/**
 * Notices that must survive a navigation ("Bewerbung angelegt", "Danke für dein Feedback!"). A command returns a
 * notice, the action stores it here, and the next page load hands it to the shell, which shows it once as a toast.
 */
export type FlashKind = "success" | "info" | "error" | "warning";
export interface Flash {
  text: string;
  kind: FlashKind;
}

const COOKIE = "flash";

export function addFlash(cookies: Cookies, text: string, kind: FlashKind = "success"): void {
  const list = [...readFlash(cookies), { text, kind }].slice(-5);
  cookies.set(COOKIE, JSON.stringify(list), { path: "/", httpOnly: true, sameSite: "lax", maxAge: 60 });
}

function readFlash(cookies: Cookies): Flash[] {
  const raw = cookies.get(COOKIE);
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter(
      (item): item is Flash =>
        typeof item?.text === "string" && ["success", "info", "error", "warning"].includes(item?.kind),
    );
  } catch {
    return [];
  }
}

/** Returns the pending notices and clears them, so each is shown once. */
export function takeFlash(cookies: Cookies): Flash[] {
  const list = readFlash(cookies);
  if (list.length) cookies.delete(COOKIE, { path: "/" });
  return list;
}
