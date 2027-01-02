import { requireSecret } from '@plan/types';
import { UNSUBSCRIBE_SEAL_PURPOSE } from './unsubscribe.js';
import { deriveSealKey } from './seal.js';

export class NotificationsConfigError extends Error {
  override readonly name = 'NotificationsConfigError';
}

export interface SmtpConfig {
  host: string;
  port: number;
  /** Implicit TLS (port 465). STARTTLS is negotiated automatically when the server offers it. */
  secure: boolean;
  user?: string;
  password?: string;
  /** RFC 5322 `From` value. */
  from: string;
}

type Env = Record<string, string | undefined>;

const isProduction = (env: Env): boolean => env.NODE_ENV === 'production';

function parseBool(value: string | undefined, name: string): boolean {
  if (value === undefined || value.trim() === '') return false;
  const v = value.trim().toLowerCase();
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  throw new NotificationsConfigError(`${name} must be true or false`);
}

/**
 * SMTP transport settings from `SMTP_*` / `EMAIL_FROM`. Locally these point at Mailpit
 * (localhost:1025). In production a real relay is mandatory: authentication or TLS, and no
 * "development" defaults.
 */
export function loadSmtpConfig(env: Env = process.env): SmtpConfig {
  const host = env.SMTP_HOST?.trim();
  if (!host) throw new NotificationsConfigError('SMTP_HOST is required');
  const port = Number(env.SMTP_PORT ?? '25');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new NotificationsConfigError('SMTP_PORT must be a valid port number');
  }
  const secure = parseBool(env.SMTP_SECURE, 'SMTP_SECURE');
  const from = env.EMAIL_FROM?.trim();
  if (!from) throw new NotificationsConfigError('EMAIL_FROM is required');
  if (/[\r\n]/.test(from)) throw new NotificationsConfigError('EMAIL_FROM must be a single line');
  const user = env.SMTP_USER?.trim() || undefined;
  const password = env.SMTP_PASSWORD || undefined;
  if ((user && !password) || (!user && password)) {
    throw new NotificationsConfigError('SMTP_USER and SMTP_PASSWORD must be set together');
  }
  if (isProduction(env) && !secure && !user) {
    throw new NotificationsConfigError(
      'In production SMTP needs TLS (SMTP_SECURE=true) or authenticated STARTTLS (SMTP_USER/SMTP_PASSWORD)',
    );
  }
  return { host, port, secure, ...(user ? { user } : {}), ...(password ? { password } : {}), from };
}

export interface InvitationDeliveryConfig {
  /** Public web origin used to build `/invites/<token>` links (no trailing slash). */
  appUrl: string;
  /** Key that opens the sealed token in invitation outbox events. */
  sealKey: Buffer;
  /** Key of the unsubscribe links in notification e-mails: the worker makes them, the API reads them. */
  unsubscribeKey: Buffer;
}

export const INVITATION_SEAL_PURPOSE = 'invitation-token';

/**
 * The key is derived from `INVITATION_SEAL_KEY`, or from `SESSION_SECRET` when that is unset (so a
 * single-secret deployment works), and is shared by the API (seals) and the worker (opens).
 */
export function loadInvitationDeliveryConfig(env: Env = process.env): InvitationDeliveryConfig {
  const appUrl = env.APP_URL?.trim().replace(/\/+$/, '');
  if (!appUrl) throw new NotificationsConfigError('APP_URL is required');
  let url: URL;
  try {
    url = new URL(appUrl);
  } catch {
    throw new NotificationsConfigError('APP_URL must be an absolute URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new NotificationsConfigError('APP_URL must be an http(s) URL');
  }
  if (isProduction(env) && url.protocol !== 'https:') {
    throw new NotificationsConfigError('APP_URL must use https in production');
  }
  const secret = requireSecret(
    'INVITATION_SEAL_KEY (or SESSION_SECRET)',
    env.INVITATION_SEAL_KEY?.trim() || env.SESSION_SECRET,
    { production: isProduction(env), error: NotificationsConfigError },
  );
  return {
    appUrl: url.origin + url.pathname.replace(/\/+$/, ''),
    sealKey: deriveSealKey(secret, INVITATION_SEAL_PURPOSE),
    unsubscribeKey: deriveSealKey(secret, UNSUBSCRIBE_SEAL_PURPOSE),
  };
}
