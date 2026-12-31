// Sending mail. Every mail is multipart text + HTML, from DEFAULT_FROM_EMAIL, and signed "Dein Team von
// jobklick.it". Mails are sent by queue tasks, never inside a request. Logs never contain addresses, contents or SMTP
// details. Without EMAIL_HOST, development prints mails to the console.
import { appendFileSync } from "node:fs";
import nodemailer, { type Transporter } from "nodemailer";
import { env } from "../../env.ts";

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

let transport: Transporter | undefined;

function transporter(): Transporter {
  const config = env.mail;
  transport ??= nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.ssl,
    requireTLS: config.tls,
    auth: config.user ? { user: config.user, pass: config.password } : undefined,
    connectionTimeout: config.timeoutSeconds * 1000,
    greetingTimeout: config.timeoutSeconds * 1000,
    socketTimeout: config.timeoutSeconds * 1000,
  });
  return transport;
}

/** Check the same SMTP connection used by the worker without sending a message. */
export async function verifySmtp(): Promise<void> {
  if (!env.mail.host) throw new Error("SMTP disabled");
  await transporter().verify();
}

/** Mails "sent" while testing (no SMTP host, not debug printing): tests read and clear this. */
export const outbox: Mail[] = [];

/** Sends one mail. Returns false when mail is not configured; delivery errors reach the caller (the task retries). */
export async function sendMail(mail: Mail): Promise<boolean> {
  if (process.env.VITEST) {
    outbox.push(mail);
    return true;
  }
  // End-to-end tests only (env.e2eMailOutbox refuses outside an *_e2e database): one JSON line per mail.
  const e2eOutbox = env.e2eMailOutbox;
  if (e2eOutbox) {
    appendFileSync(e2eOutbox, `${JSON.stringify(mail)}\n`);
    return true;
  }
  if (!env.mail.host) {
    if (!env.debug) return false;
    console.log(`--- mail (console) ---\nTo: ${mail.to}\nSubject: ${mail.subject}\n\n${mail.text}\n---`);
    return true;
  }
  await transporter().sendMail({ from: env.mail.from, ...mail });
  return true;
}

/** Escapes text for HTML. */
export function esc(value: unknown): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");
}

/** A lime call-to-action button. */
export function button(href: string, label: string): string {
  return `<p><a href="${esc(href)}" style="display:inline-block;padding:12px 20px;background:#c6f135;color:#111;border-radius:8px;font-weight:bold;">${esc(label)}</a></p>`;
}

/** The HTML frame of every mail (the old `accounts/emails/base.html`, with its final line break). `content` is
 *  already escaped HTML. */
export function layout(title: string, content: string): string {
  const app = esc(env.appSiteUrl);
  return `<!doctype html>
<html lang="de">
  <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>${esc(title)}</title></head>
  <body style="margin:0;padding:24px;background:#f4f3ee;color:#111;font-family:Arial,sans-serif;line-height:1.6;">
    <div style="max-width:560px;margin:0 auto;padding:32px;background:#fff;border:2px solid #111;border-radius:16px;">
      <p style="font-size:20px;font-weight:bold;margin-top:0;">jobklick.it</p>
      ${content}
      <p style="font-size:12px;margin-top:32px;"><a href="${app}/impressum">Impressum</a>&emsp;<a href="${app}/datenschutz">Datenschutz</a></p>
    </div>
  </body>
</html>
`;
}

export const SIGNATURE = "Dein Team von jobklick.it";
