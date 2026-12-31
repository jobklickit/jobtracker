// Account mails: welcome, the password reset and the address confirmation. Each is sent by a queue task: a failure is retried and never undoes
// the signup.
import { eq } from "drizzle-orm";
import { getDb } from "../../db/client.ts";
import { users } from "../../db/schema/index.ts";
import { env } from "../../env.ts";
import { defineTask } from "../../queue/boss.ts";
import { SIGNATURE, button, esc, layout, sendMail, type Mail } from "../notifications/mail.ts";

export function welcomeMail(to: string): Mail {
  const app = env.appSiteUrl;
  const site = env.publicSiteUrl;
  return {
    to,
    subject: "Willkommen bei jobklick.it",
    text: `Willkommen bei jobklick.it!

Dein Konto ist bereit. Speichere interessante Stellen und behalte deine Bewerbungen im Blick.

Hier kannst du dich anmelden: ${app}/login

So funktioniert's: ${site}/docs/

${SIGNATURE}
`,
    html: layout(
      "Willkommen bei jobklick.it",
      `<h1>Willkommen!</h1>
      <p>Dein Konto ist bereit. Speichere interessante Stellen und behalte deine Bewerbungen im Blick.</p>
      ${button(`${app}/login`, "Zu jobklick.it")}
      <p><a href="${esc(site)}/docs/">So funktioniert's</a></p>
      <p>${SIGNATURE}</p>`,
    ),
  };
}

// The reset link and the address confirmation. Their tasks are in
// recovery.ts; the links carry a token, so these builders take the finished URL.

export function passwordResetMail(to: string, url: string): Mail {
  return {
    to,
    subject: "Neues Passwort für jobklick.it",
    text: `Du möchtest ein neues Passwort für jobklick.it festlegen.

Hier geht's weiter: ${url}

Der Link gilt eine Stunde und funktioniert nur einmal. Wenn du kein neues Passwort angefordert hast, ignoriere diese E-Mail einfach. Dein Passwort bleibt dann, wie es ist.

${SIGNATURE}
`,
    html: layout(
      "Neues Passwort für jobklick.it",
      `<h1>Neues Passwort</h1>
      <p>Du möchtest ein neues Passwort für jobklick.it festlegen.</p>
      ${button(url, "Neues Passwort festlegen")}
      <p>Der Link gilt eine Stunde und funktioniert nur einmal. Wenn du kein neues Passwort angefordert hast, ignoriere diese E-Mail einfach. Dein Passwort bleibt dann, wie es ist.</p>
      <p>${SIGNATURE}</p>`,
    ),
  };
}

export function verifyEmailMail(to: string, url: string): Mail {
  return {
    to,
    subject: "Bestätige deine E-Mail-Adresse – jobklick.it",
    text: `Bitte bestätige, dass diese E-Mail-Adresse zu deinem Konto bei jobklick.it gehört.

Hier bestätigst du sie: ${url}

Der Link gilt 48 Stunden. Wenn du kein Konto bei jobklick.it hast, ignoriere diese E-Mail einfach.

${SIGNATURE}
`,
    html: layout(
      "Bestätige deine E-Mail-Adresse",
      `<h1>Bestätige deine E-Mail-Adresse</h1>
      <p>Bitte bestätige, dass diese E-Mail-Adresse zu deinem Konto bei jobklick.it gehört.</p>
      ${button(url, "E-Mail-Adresse bestätigen")}
      <p>Der Link gilt 48 Stunden. Wenn du kein Konto bei jobklick.it hast, ignoriere diese E-Mail einfach.</p>
      <p>${SIGNATURE}</p>`,
    ),
  };
}

export const sendWelcome = defineTask<{ userId: number }>({
  name: "mail-welcome",
  async handler({ userId }) {
    const [user] = await getDb().select({ email: users.email }).from(users).where(eq(users.id, userId));
    if (user?.email) await sendMail(welcomeMail(user.email));
  },
});
