// The signed-out forms: login, registration, password reset.
import { z } from "zod";
import { checkbox, email, password } from "./fields.ts";

export const PASSWORD_RULES = "Mindestens 10 Zeichen, nicht nur Zahlen, kein gängiges Passwort.";

/** The e-mail is posted as `username` (the old form's field name, which password managers know). Not validated as
 *  an address: a typo must get the same answer as a wrong password. */
export const loginSchema = z.object({
  username: z
    .string()
    .trim()
    .min(1)
    .max(254)
    .transform((value) => value.toLowerCase()),
  password: password(),
  next: z.string().max(2000).default(""),
});

export const registerSchema = z.object({
  email: email(),
  password1: password(),
  password2: password(),
  // Art. 8 DSGVO / § 107 BGB: younger users need their parents' consent, which we don't collect.
  terms: checkbox("Bitte bestätige das, um ein Konto anzulegen."),
});

/** "Passwort vergessen?": the address of the account. */
export const forgotPasswordSchema = z.object({ email: email() });

/** The new password from a reset link, twice (the field names of the settings' "Passwort ändern"). The rules are
 *  checked by the command, which knows the account. */
export const resetPasswordSchema = z.object({
  new_password1: password(),
  new_password2: password(),
});
