// Einstellungen: one load, one action per operation. Each action runs one command; a
// validation error comes back as `{errors, values}` with the hidden field `op` naming the form it belongs to.
import type { Actions, PageServerLoadEvent } from "./$types";
import { redirect } from "@sveltejs/kit";
import { aiSettings, saveOwnModel, testOwnModel } from "#lib/server/ai/settings.ts";
import { env } from "#lib/server/env.ts";
import {
  changeEmail,
  changePassword,
  deleteAccount,
  rotateCalendarFeed,
  rotateInviteKey,
  saveAutomation,
  saveNotifications,
  settingsPage,
} from "#lib/server/features/accounts/settings.ts";
import { PASSWORD_RULES } from "#lib/server/features/accounts/passwords.ts";
import { clearSessionCookies } from "#lib/server/features/accounts/signin.ts";
import { createToken, revokeToken } from "#lib/server/features/accounts/tokens.ts";
import { addFlash } from "#lib/server/http/flash.ts";
import { act, failed } from "#lib/server/http/forms.ts";
import { signedIn, signedInLoad } from "#lib/server/http/signed-in.ts";

export async function load(event: PageServerLoadEvent) {
  const ctx = signedInLoad(event);
  const [page, ai] = await Promise.all([settingsPage(ctx), aiSettings(ctx)]);
  const origin = event.url.origin;
  const feedUrl = `${origin}/kalender/${page.feedToken}.ics`;
  return {
    email: page.email,
    // Shown under "Neues Passwort"; defined once next to the rules it describes.
    passwordRules: PASSWORD_RULES,
    inviteUrl: `${origin}/invite/${page.inviteKey}`,
    invitees: page.invitees,
    preferences: page.preferences,
    mailReady: page.mailReady,
    feedUrl,
    webcalUrl: `webcal://${feedUrl.split("://")[1]}`,
    tokens: page.tokens,
    mcpUrl: `${origin}/mcp`,
    docsUrl: `${env.publicSiteUrl}/docs/ki-assistenten/`,
    ai,
  };
}

const SAVED = "Gespeichert";
const EMAIL_CHANGED = "Gespeichert. Bitte bestätige die neue Adresse mit dem Link, den wir dir geschickt haben.";

export const actions = {
  email: async (event) =>
    act(event.request, async (fields) => {
      const changed = await changeEmail(signedIn(event), fields);
      return { op: "email", notice: changed ? EMAIL_CHANGED : SAVED };
    }),

  password: async (event) =>
    act(event.request, async (fields) => {
      // The current browser stays signed in, the user's other sessions end.
      await changePassword(signedIn(event), fields, { keepSession: event.locals.session?.token });
      return { op: "password", notice: "Passwort geändert. Dein Kalender-Link wurde erneuert." };
    }),

  delete: async (event) => {
    const result = await act(event.request, (fields) => deleteAccount(signedIn(event), fields));
    if (result) return result;
    // The user row is gone and its sessions with it (cascade); the browser's cookie goes too.
    clearSessionCookies(event.cookies);
    addFlash(event.cookies, "Dein Konto und alle Daten sind gelöscht.");
    redirect(303, "/");
  },

  automation: async (event) =>
    act(event.request, async (fields) => {
      await saveAutomation(signedIn(event), fields);
      return { op: "automation", notice: SAVED };
    }),

  notifications: async (event) =>
    act(event.request, async (fields) => {
      await saveNotifications(signedIn(event), fields);
      return { op: "notifications", notice: SAVED };
    }),

  own: async (event) => {
    const result = await act(event.request, async (fields) => {
      await saveOwnModel(signedIn(event), fields);
      return { op: "own", notice: SAVED };
    });
    // The key is write-only: a failed save does not send it back either.
    if (failed(result)) delete result.data.values.api_key;
    return result;
  },

  test: async (event) => {
    const result = await act(event.request, async (fields) => ({
      op: "test",
      notice: await testOwnModel(signedIn(event), fields),
    }));
    if (failed(result)) delete result.data.values.api_key;
    return result;
  },

  token: async (event) =>
    act(event.request, async (fields) => {
      const newToken = await createToken(signedIn(event), fields);
      return { op: "token", notice: SAVED, newToken };
    }),

  revoke: async (event) =>
    act(event.request, async (fields) => {
      const revoked = await revokeToken(signedIn(event), fields);
      return { op: "revoke", notice: "Token gelöscht", revoked };
    }),

  rotateInvite: async (event) =>
    act(event.request, async () => {
      await rotateInviteKey(signedIn(event));
      return { op: "rotateInvite", notice: "Neuer Einladungslink. Der bisherige gilt nicht mehr." };
    }),

  rotateFeed: async (event) =>
    act(event.request, async () => {
      await rotateCalendarFeed(signedIn(event));
      return { op: "rotateFeed", notice: "Kalender-Link erneuert. Abonniere den neuen Link in deiner Kalender-App." };
    }),
} satisfies Actions;
