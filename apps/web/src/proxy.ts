import { NextResponse, type NextRequest } from 'next/server';
import { isSameOriginRequest } from './lib/auth/csrf';
import { tryReadAuthEnv } from './lib/auth/env';
import { clientIpFromForwardedFor } from './lib/auth/forward';
import { RecordingJar, renewSession } from './lib/auth/proxy-session';
import { getAuthRuntime } from './lib/auth/server';
import { AuthRateLimiter, authRateLimit } from './lib/security/auth-rate-limit';
import { buildCsp, createNonce, staticSecurityHeaders } from './lib/security/csp';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Endpoints that start or finish an OIDC round trip: limited per visitor address. */
const AUTH_LIMITED = new Set(['/auth/login', '/auth/callback']);

let limiter: AuthRateLimiter | undefined;
const authLimiter = (): AuthRateLimiter => (limiter ??= new AuthRateLimiter(authRateLimit()));

/** Answers of the proxy itself (refusals) carry the same security headers as every other response. */
function refusal(
  status: number,
  code: string,
  message: string,
  extra: Record<string, string> = {},
): NextResponse {
  const res = NextResponse.json({ error: { code, message } }, { status });
  for (const { key, value } of staticSecurityHeaders()) res.headers.set(key, value);
  res.headers.set('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(extra)) res.headers.set(k, v);
  return res;
}

/**
 * Runs before every page, server action and route handler:
 *  1. CSRF: a state-changing request (server action, route handler) must come from this site (Origin, else Referer;
 *     `Sec-Fetch-Site` when sent). Logout additionally checks its per-session token.
 *  2. Sign-in endpoints are rate limited per visitor address.
 *  3. A fresh CSP nonce per response (Next.js applies it to its own scripts).
 *  4. Keeps the access token usable: server components cannot write cookies, so renewal happens here, before
 *     rendering (the new cookies go to the render and to the browser). It never decides access.
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  const env = tryReadAuthEnv();
  const path = request.nextUrl.pathname;

  if (!SAFE_METHODS.has(request.method.toUpperCase())) {
    const origins = [env?.appOrigin, request.nextUrl.origin].filter(
      (o): o is string => typeof o === 'string',
    );
    if (!origins.some((origin) => isSameOriginRequest(request, origin))) {
      return refusal(403, 'CSRF_REJECTED', 'Cross-site request refused');
    }
  }

  if (env && AUTH_LIMITED.has(path)) {
    const ip = clientIpFromForwardedFor(
      request.headers.get('x-forwarded-for'),
      env.trustedProxyHops,
    );
    const retryAfter = ip ? authLimiter().hit(ip) : 0;
    if (retryAfter > 0) {
      return refusal(429, 'RATE_LIMITED', 'Too many sign-in attempts', {
        'Retry-After': String(retryAfter),
      });
    }
  }

  const nonce = createNonce();
  const csp = buildCsp(nonce);
  const finish = (cookieChanges?: RecordingJar): NextResponse => {
    const headers = new Headers(request.headers);
    headers.set('x-nonce', nonce);
    headers.set('Content-Security-Policy', csp);
    const response = NextResponse.next({ request: { headers } });
    response.headers.set('Content-Security-Policy', csp);
    if (cookieChanges) {
      for (const { name, value, options } of cookieChanges.sets)
        response.cookies.set(name, value, options);
      for (const { name, options } of cookieChanges.deletes) {
        response.cookies.set(name, '', {
          ...options,
          httpOnly: true,
          sameSite: 'lax',
          maxAge: 0,
          expires: new Date(0),
        });
      }
    }
    return response;
  };

  // The auth routes and the probe manage (or need) no session renewal.
  if (!env || path.startsWith('/auth/') || path === '/health') return finish();
  try {
    const { store, oidc } = getAuthRuntime();
    const jar = new RecordingJar((name) => request.cookies.get(name)?.value);
    await renewSession(jar, store, oidc);
    if (!jar.changed) return finish();
    for (const { name, value } of jar.sets) request.cookies.set(name, value);
    for (const { name } of jar.deletes) request.cookies.delete(name);
    return finish(jar);
  } catch (error) {
    // A broken renewal must not take the whole site down; the page will treat the session as expired.
    console.error(
      '[auth] session renewal failed:',
      error instanceof Error ? error.message : 'unknown error',
    );
    return finish();
  }
}

export const config = {
  // Everything but build assets and public files (those carry the static headers of next.config.ts).
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.[a-zA-Z0-9]+$).*)'],
};
