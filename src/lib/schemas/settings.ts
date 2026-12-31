// The settings page's writes. One schema per
// write; the forms read their limits from here.
import { z } from "zod";
import { checkbox, email, password, text } from "./fields.ts";

/** "E-Mail ändern": the new address and the current password. */
export const emailChange = z.object({ email: email(), password: password() });

/** "Passwort ändern". The rules (length, similarity, common, numeric) are checked by the command. */
export const passwordChange = z.object({
  old_password: password(),
  new_password1: password(),
  new_password2: password(),
});

/** "Konto löschen": the password confirms it. */
export const accountDelete = z.object({ password: password() });

/** KI → "Automatisch": what runs without a click. Switches absent from the form are off. */
export const automation = z.object({
  ai_parsing: checkbox(),
  ai_matching: checkbox(),
  detailed_steps: checkbox(),
});

/** Days without an answer before a follow-up is suggested; 0 = never. In the order the choice shows them. */
export const FOLLOW_UP_CHOICES = [10, 14, 21, 0] as const;

/** Erinnerungen: the follow-up delay and, where mail can go out, the two mail switches. */
export const notifications = z.object({
  follow_up_days: z
    .union([z.string(), z.number()])
    .transform(String)
    .pipe(z.enum(FOLLOW_UP_CHOICES.map(String) as [string, ...string[]]))
    .transform(Number),
  weekly_email: checkbox(),
  daily_email: checkbox(),
});

/** What a token opens: `api` the REST API and MCP (header only), `mcp` only the MCP tools (also in the URL). */
export const TOKEN_SCOPES = ["api", "mcp"] as const;

/** A new API token: what it is for, and its scope (tokens issued without one are full API tokens). */
export const tokenCreate = z.object({ name: text(60), scope: z.enum(TOKEN_SCOPES).default("api") });

/** Revoking a token by its id. */
export const tokenRevoke = z.object({
  id: z
    .union([z.string(), z.number()], { error: "Ungültiger Token." })
    .transform(String)
    .pipe(z.string().regex(/^\d{1,18}$/, "Ungültiger Token."))
    .transform(Number),
});
