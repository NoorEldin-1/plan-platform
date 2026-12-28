import { parseKeyring, type TokenKeyring } from '@plan/social-connectors';

export const ONE_OS_RUNTIME = Symbol.for('plan:one-os-runtime');

export interface OneOsRuntime {
  /** Address of the One OS API, without a slash at the end. */
  baseUrl: string;
  /** Seals the key of each organization at rest (the keys of the social account tokens). */
  keyring: TokenKeyring;
  timeoutMs: number;
  /** An organization is read again after this long. */
  syncEveryMs: number;
}

/**
 * `ONE_OS_API_URL` is set by whoever runs this server, never by a visitor, so nobody can point Plane at an address of
 * their choice. Without it the link does not exist: no screen shows it and the routes answer 503.
 */
export function loadOneOsRuntime(
  env: Record<string, string | undefined> = process.env,
): OneOsRuntime | null {
  const raw = env.ONE_OS_API_URL?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('ONE_OS_API_URL is not a valid address');
  }
  if (url.protocol !== 'https:' && (env.NODE_ENV === 'production' || url.protocol !== 'http:'))
    throw new Error('ONE_OS_API_URL must start with https://');
  if (url.username || url.password || url.search || url.hash)
    throw new Error('ONE_OS_API_URL must be a plain address: no credentials, query or fragment');
  const keys = env.SOCIAL_TOKEN_ENCRYPTION_KEYS?.trim();
  if (!keys) throw new Error('ONE_OS_API_URL needs SOCIAL_TOKEN_ENCRYPTION_KEYS');
  const seconds = Number(env.ONE_OS_SYNC_SECONDS?.trim() || 300);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86_400)
    throw new Error('ONE_OS_SYNC_SECONDS must be an integer from 1 to 86400');
  return {
    baseUrl: url.href.replace(/\/+$/, ''),
    keyring: parseKeyring(keys),
    timeoutMs: 10_000,
    syncEveryMs: seconds * 1000,
  };
}
