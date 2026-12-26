import "server-only";
import nodemailer from "nodemailer";
import { env, isSmtpConfigured } from "./env";

export type MailResult = { sent: true } | { sent: false; reason: "not_configured" | "error"; detail?: string };

/**
 * Sends an email via SMTP. If SMTP is not configured:
 *  - in development, logs the message to the server console so flows can be tested;
 *  - in production, returns { sent: false, reason: "not_configured" } (callers must handle it).
 */
export async function sendMail(to: string, subject: string, text: string): Promise<MailResult> {
  const e = env();
  if (!isSmtpConfigured(e)) {
    // Console transport: always in development; in production builds ONLY for disposable *_test databases (E2E).
    const testConsole = process.env.MAIL_TRANSPORT === "console" && /\/[A-Za-z0-9_]+_test(\?|$)/.test(e.DATABASE_URL);
    if (e.NODE_ENV !== "production" || testConsole) {
      console.info(`\n[mail:dev-console] To: ${to}\nSubject: ${subject}\n\n${text}\n`);
      return { sent: true };
    }
    return { sent: false, reason: "not_configured" };
  }
  try {
    const transport = nodemailer.createTransport({
      host: e.SMTP_HOST,
      port: e.SMTP_PORT,
      secure: e.SMTP_PORT === 465,
      auth: { user: e.SMTP_USER, pass: e.SMTP_PASS },
      // Fail fast: enquiry and sign-in requests wait on this (nodemailer's defaults are minutes). The outbox retries.
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
    await transport.sendMail({ from: e.EMAIL_FROM, to, subject, text });
    return { sent: true };
  } catch (err) {
    return { sent: false, reason: "error", detail: err instanceof Error ? err.message : String(err) };
  }
}
