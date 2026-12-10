import { createTransport, type Transporter } from 'nodemailer';
import type { SmtpConfig } from './config.js';

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Extra headers (for example `X-PLAN-Event-Id`). Values must be single-line. */
  headers?: Record<string, string>;
}

export interface SentEmail {
  messageId: string;
}

/** The only seam between PLAN and an e-mail relay. */
export interface EmailTransport {
  send(message: EmailMessage): Promise<SentEmail>;
  /** Releases pooled connections. */
  close?(): Promise<void>;
}

const hasLineBreak = (v: string): boolean => /[\r\n]/.test(v);

/** Defence in depth: nodemailer already folds headers, but we refuse header-splitting input outright. */
export function assertSafeMessage(message: EmailMessage): void {
  if (hasLineBreak(message.to) || hasLineBreak(message.subject)) {
    throw new Error('E-mail recipient and subject must be single-line values');
  }
  for (const [name, value] of Object.entries(message.headers ?? {})) {
    if (hasLineBreak(name) || hasLineBreak(value))
      throw new Error('E-mail headers must be single-line values');
  }
}

/** SMTP via nodemailer (Mailpit locally, the real relay in production). */
export function createSmtpTransport(config: SmtpConfig): EmailTransport {
  const transporter: Transporter = createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    ...(config.user ? { auth: { user: config.user, pass: config.password ?? '' } } : {}),
    // The invitation link must reach the invitee over TLS whenever the relay offers it.
    requireTLS: !config.secure && Boolean(config.user),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  return {
    async send(message) {
      assertSafeMessage(message);
      const info = (await transporter.sendMail({
        from: config.from,
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
        ...(message.headers ? { headers: message.headers } : {}),
      })) as { messageId: string };
      return { messageId: info.messageId };
    },
    async close() {
      transporter.close();
    },
  };
}
