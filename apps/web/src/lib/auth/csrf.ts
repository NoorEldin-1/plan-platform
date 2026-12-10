import { verifyCsrfToken } from '@plan/auth';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

interface RequestLike {
  method: string;
  headers: { get(name: string): string | null };
}

function originOf(value: string | null): string | null {
  if (!value || value === 'null') return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/**
 * Same-origin check for state-changing requests (defence in depth next to the token):
 *  - the browser-supplied `Origin` must equal the app origin, falling back to `Referer`;
 *  - `Sec-Fetch-Site`, when present, must say same-origin;
 *  - a request carrying neither Origin nor Referer is refused (fail closed).
 * Safe methods are not checked: they must never change state.
 */
export function isSameOriginRequest(req: RequestLike, appOrigin: string): boolean {
  if (SAFE_METHODS.has(req.method.toUpperCase())) return true;
  const fetchSite = req.headers.get('sec-fetch-site');
  if (fetchSite !== null && fetchSite !== 'same-origin') return false;
  const origin = originOf(req.headers.get('origin'));
  if (origin !== null) return origin === appOrigin;
  if (req.headers.get('origin') !== null) return false; // "null" or unparsable
  const referer = originOf(req.headers.get('referer'));
  return referer !== null && referer === appOrigin;
}

export interface CsrfCheckInput {
  req: RequestLike;
  appOrigin: string;
  secret: string;
  /** Session id the token must be bound to. */
  sessionId: string;
  /** Token from the `x-csrf-token` header or the `csrf` form field. */
  token: unknown;
}

/** State-changing requests need BOTH a same-origin request AND a valid per-session token. */
export function passesCsrf({ req, appOrigin, secret, sessionId, token }: CsrfCheckInput): boolean {
  if (SAFE_METHODS.has(req.method.toUpperCase())) return true;
  return isSameOriginRequest(req, appOrigin) && verifyCsrfToken(secret, sessionId, token);
}
