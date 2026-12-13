/**
 * Response headers of every API answer (JSON, CSV, file streams, errors, probes, metrics). The API never serves
 * HTML, so its CSP forbids everything; the web app sets its own, nonce-based policy (apps/web/src/proxy.ts).
 */
export const API_SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy':
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-site',
  'X-DNS-Prefetch-Control': 'off',
});

/** One year, all subdomains (RFC 6797). Only meaningful over TLS; browsers ignore it on plain HTTP. */
export const HSTS_VALUE = 'max-age=31536000; includeSubDomains';

export interface SecurityHeadersOptions {
  /** Always send Strict-Transport-Security (TLS terminated in front of the API). */
  hsts: boolean;
}

/** `HSTS_ENABLED=true|false`; defaults to on in production (TLS is terminated by the reverse proxy there). */
export function loadSecurityHeadersOptions(
  env: Record<string, string | undefined> = process.env,
): SecurityHeadersOptions {
  const raw = env.HSTS_ENABLED?.trim().toLowerCase();
  if (raw !== undefined && raw !== '' && raw !== 'true' && raw !== 'false') {
    throw new Error('HSTS_ENABLED must be true or false');
  }
  return {
    hsts: raw === 'true' || ((raw === undefined || raw === '') && env.NODE_ENV === 'production'),
  };
}

interface HeaderRequest {
  secure?: boolean;
}
interface HeaderResponse {
  setHeader(name: string, value: string): void;
  removeHeader(name: string): void;
}

export function securityHeadersMiddleware(
  options: SecurityHeadersOptions,
): (req: HeaderRequest, res: HeaderResponse, next: () => void) => void {
  return (req, res, next) => {
    for (const [name, value] of Object.entries(API_SECURITY_HEADERS)) res.setHeader(name, value);
    // API answers are per caller: never stored by shared caches (a handler may still set its own policy).
    res.setHeader('Cache-Control', 'no-store');
    if (options.hsts || req.secure === true) res.setHeader('Strict-Transport-Security', HSTS_VALUE);
    res.removeHeader('X-Powered-By');
    next();
  };
}
