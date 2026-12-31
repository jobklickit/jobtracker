import { env } from "../src/lib/server/env.ts";
import { verifySmtp } from "../src/lib/server/features/notifications/mail.ts";

const { host, port, user, password, ssl, tls } = env.mail;
if (!host || !user || !password) {
  console.error("Set EMAIL_HOST, EMAIL_HOST_USER and EMAIL_HOST_PASSWORD to check SMTP authentication.");
  process.exitCode = 1;
} else if (!ssl && !tls) {
  console.error("Enable EMAIL_USE_TLS or EMAIL_USE_SSL before checking SMTP credentials.");
  process.exitCode = 1;
} else {
  try {
    await verifySmtp();
    console.log("SMTP authentication succeeded. No mail was sent.");
  } catch (error) {
    // Never print SMTP response text, server greetings, credentials or AUTH arguments.
    const details: Record<string, unknown> = error instanceof Error ? (error as Error & Record<string, unknown>) : {};
    const codes = [details["code"], details["originalCode"], details["timeoutType"]].filter(
      (value) => typeof value === "string" && /^[A-Z][A-Z0-9_]{1,48}$/.test(value),
    );
    const reply = typeof details["responseCode"] === "number" ? ` SMTP ${details["responseCode"]}` : "";
    const stage = String(details["command"] ?? "").split(" ")[0] ?? "";
    const command = ["CONN", "EHLO", "HELO", "STARTTLS", "AUTH"].includes(stage) ? ` ${stage}` : "";
    const mode = ssl ? "TLS" : "STARTTLS";
    const reason = codes.join(" ") || "unknown error";
    console.error(`SMTP check failed on port ${port} (${mode})${command}: ${reason}${reply}`);
    process.exitCode = 1;
  }
}
