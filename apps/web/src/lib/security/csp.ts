/**
 * Content Security Policy of the web app (task 4.8a). Scripts run only with the per-request nonce (plus what those
 * scripts load, `strict-dynamic`): no `unsafe-inline` scripts, no `unsafe-eval` outside `next dev`. Styles allow
 * inline `style` attributes (React writes them; they cannot execute code). Network access is limited to this
 * origin, the realtime socket of the API and the object storage that presigned up/downloads go to.
 */
export interface CspEnv {
  NODE_ENV?: string;
  APP_URL?: string;
  API_URL?: string;
  REALTIME_URL?: string;
  OIDC_ISSUER?: string;
  S3_ENDPOINT?: string;
  S3_PUBLIC_ENDPOINT?: string;
  /** Extra origins (space or comma separated) for `connect-src`, `img-src` and `media-src`. */
  CSP_EXTRA_ORIGINS?: string;
  /** Where browsers POST CSP violation reports (optional). */
  CSP_REPORT_URI?: string;
}

/** 128 random bits, base64. A fresh one per response. */
export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function originOf(raw: string | undefined): string | undefined {
  if (!raw?.trim()) return undefined;
  try {
    const url = new URL(raw.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

/** The WebSocket origin (`ws:` / `wss:`) of an http(s) origin. */
const wsOf = (origin: string): string => origin.replace(/^http/, 'ws');

export function buildCsp(nonce: string, env: CspEnv = process.env): string {
  const dev = env.NODE_ENV === 'development';
  const realtime = originOf(env.REALTIME_URL) ?? originOf(env.API_URL);
  const storage = originOf(env.S3_PUBLIC_ENDPOINT) ?? originOf(env.S3_ENDPOINT);
  const extra = (env.CSP_EXTRA_ORIGINS ?? '')
    .split(/[\s,]+/)
    .map((o) => originOf(o))
    .filter((o): o is string => o !== undefined);
  const network = [
    ...new Set([
      ...(realtime ? [realtime, wsOf(realtime)] : []),
      ...(storage ? [storage] : []),
      ...extra,
    ]),
  ];
  const issuer = originOf(env.OIDC_ISSUER);
  const https = originOf(env.APP_URL)?.startsWith('https:') === true;
  const directives: [string, string[]][] = [
    ['default-src', ["'self'"]],
    [
      'script-src',
      ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(dev ? ["'unsafe-eval'"] : [])],
    ],
    ['style-src', ["'self'", "'unsafe-inline'"]],
    ['img-src', ["'self'", 'data:', 'blob:', ...network.filter((o) => o.startsWith('http'))]],
    ['media-src', ["'self'", 'blob:', ...network.filter((o) => o.startsWith('http'))]],
    ['font-src', ["'self'", 'data:']],
    ['connect-src', ["'self'", ...network, ...(dev ? ['ws:'] : [])]],
    ['worker-src', ["'self'", 'blob:']],
    ['frame-src', ["'none'"]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'self'"]],
    // Sign-in and sign-out continue at the identity provider (Chrome applies form-action to the redirect).
    ['form-action', ["'self'", ...(issuer ? [issuer] : [])]],
    ['frame-ancestors', ["'none'"]],
    ...(https ? ([['upgrade-insecure-requests', []]] as [string, string[]][]) : []),
    ...(env.CSP_REPORT_URI?.trim()
      ? ([['report-uri', [env.CSP_REPORT_URI.trim()]]] as [string, string[]][])
      : []),
  ];
  return directives.map(([name, values]) => [name, ...values].join(' ')).join('; ');
}

/** Static headers of every web response (pages, route handlers, assets); see next.config.ts. */
export function staticSecurityHeaders(env: CspEnv = process.env): { key: string; value: string }[] {
  const headers = [
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    {
      key: 'Permissions-Policy',
      value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
    },
    { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
    { key: 'X-DNS-Prefetch-Control', value: 'off' },
  ];
  if (originOf(env.APP_URL)?.startsWith('https:') === true) {
    headers.push({
      key: 'Strict-Transport-Security',
      value: 'max-age=31536000; includeSubDomains',
    });
  }
  return headers;
}
