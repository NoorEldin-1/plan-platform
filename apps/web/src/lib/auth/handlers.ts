import { timingSafeEqual } from 'node:crypto';
import { OidcClientError } from '@plan/auth';
import { NextResponse, type NextRequest } from 'next/server';
import { isLocale } from '../../i18n/config';
import { COOKIES } from '../prefs';
import { passesCsrf } from './csrf';
import { safeReturnTo } from './return-to';
import { requestJar, responseJar, type AuthRuntime } from './server';

/** Reasons shown on /login (`?error=`). Kept coarse on purpose: never echo provider messages. */
export type LoginError = 'expired' | 'state' | 'denied' | 'failed' | 'unavailable';

const ORG_COOKIE = 'plan-org';

const noStore = (res: NextResponse): NextResponse => {
  res.headers.set('cache-control', 'no-store');
  return res;
};

function redirect(runtime: AuthRuntime, path: string, status: 302 | 303 = 303): NextResponse {
  return noStore(NextResponse.redirect(new URL(path, runtime.env.appOrigin), status));
}

const loginFailure = (runtime: AuthRuntime, error: LoginError): NextResponse =>
  redirect(runtime, `/login?error=${error}`);

/** True when the string holds whitespace or a control character (kept out of the Keycloak login_hint). */
function hasControlOrSpace(value: string): boolean {
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f || /\s/.test(ch)) return true;
  }
  return false;
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** GET /auth/login: start the authorization code + PKCE flow. */
export async function handleLogin(
  request: NextRequest,
  runtime: AuthRuntime,
): Promise<NextResponse> {
  const returnTo = safeReturnTo(request.nextUrl.searchParams.get('returnTo'));
  const hint = request.nextUrl.searchParams.get('login_hint');
  const loginHint = hint && hint.length <= 254 && !hasControlOrSpace(hint) ? hint : undefined;
  // MFA step-up (task 4.8a): `step=mfa` re-authenticates (the IdP asks for the registered second factor),
  // `step=mfa-setup` asks the IdP to register one first.
  // `step=reset` / `step=register` open Keycloak's forgot-password and sign-up forms (linked from /login).
  const step = request.nextUrl.searchParams.get('step');
  // The visitor's interface language, so the identity provider's pages open in it.
  const cookieLocale = request.cookies.get(COOKIES.locale)?.value;
  const uiLocales = isLocale(cookieLocale) ? cookieLocale : undefined;
  let auth;
  try {
    if (step === 'reset') {
      const resetUrl = await runtime.oidc.createResetCredentialsUrl(uiLocales ? { uiLocales } : {});
      // The reset form needs no OIDC round trip: no flow cookie, and the visitor signs in again afterwards.
      if (resetUrl) return noStore(NextResponse.redirect(resetUrl, 302));
    }
    auth = await runtime.oidc.createAuthorizationRequest({
      ...(loginHint ? { loginHint } : {}),
      ...(uiLocales ? { uiLocales } : {}),
      ...(step === 'register' ? { flow: 'registration' as const } : {}),
      ...(step === 'mfa' ? { prompt: 'login' as const } : {}),
      ...(step === 'mfa-setup' ? { action: 'CONFIGURE_TOTP' as const } : {}),
    });
  } catch (error) {
    console.error(
      '[auth] could not start login:',
      error instanceof Error ? error.message : 'unknown error',
    );
    return loginFailure(runtime, 'unavailable');
  }
  const response = noStore(NextResponse.redirect(auth.url, 302));
  await runtime.store.writeFlow(responseJar(request, response), {
    state: auth.state,
    nonce: auth.nonce,
    codeVerifier: auth.codeVerifier,
    returnTo,
  });
  return response;
}

/** GET /auth/callback: validate state, exchange the code, create the session. */
export async function handleCallback(
  request: NextRequest,
  runtime: AuthRuntime,
): Promise<NextResponse> {
  const { store, oidc, env } = runtime;
  const params = request.nextUrl.searchParams;
  // The flow cookie is single use: it is consumed whatever the outcome.
  const done = (response: NextResponse): NextResponse => {
    store.clearFlow(responseJar(request, response));
    return response;
  };

  const flow = await store.readFlow(requestJar(request));
  if (!flow) return done(loginFailure(runtime, 'expired'));

  if (params.get('error')) return done(loginFailure(runtime, 'denied'));
  const state = params.get('state');
  if (!state || !safeEqual(state, flow.state)) return done(loginFailure(runtime, 'state'));
  // RFC 9207: when the IdP identifies itself, it must be the one we started with.
  const iss = params.get('iss');
  if (iss !== null && iss !== env.issuer) return done(loginFailure(runtime, 'state'));
  const code = params.get('code');
  if (!code) return done(loginFailure(runtime, 'failed'));

  let tokens;
  try {
    tokens = await oidc.exchangeCode({ code, codeVerifier: flow.codeVerifier, nonce: flow.nonce });
  } catch (error) {
    const reason = error instanceof OidcClientError ? error.code : 'unknown';
    console.error(`[auth] code exchange failed: ${reason}`);
    return done(
      loginFailure(runtime, reason === 'provider_unavailable' ? 'unavailable' : 'failed'),
    );
  }

  const response = redirect(runtime, safeReturnTo(flow.returnTo));
  await store.writeSession(responseJar(request, response), store.newSession(tokens));
  return done(response);
}

/** POST /auth/logout: CSRF-checked; ends the web session and the Keycloak SSO session. */
export async function handleLogout(
  request: NextRequest,
  runtime: AuthRuntime,
): Promise<NextResponse> {
  const { store, oidc, env } = runtime;
  const session = await store.readSession(requestJar(request));

  if (session) {
    let token: unknown = request.headers.get('x-csrf-token');
    if (token === null && /form/i.test(request.headers.get('content-type') ?? '')) {
      token = (await request.formData().catch(() => null))?.get('csrf');
    }
    const ok = passesCsrf({
      req: request,
      appOrigin: env.appOrigin,
      secret: env.sessionSecret,
      sessionId: session.sid,
      token,
    });
    if (!ok) {
      return noStore(
        NextResponse.json(
          { error: { code: 'CSRF_FAILED', message: 'The request could not be verified' } },
          { status: 403 },
        ),
      );
    }
  }

  let target = env.postLogoutRedirectUri;
  if (session) {
    try {
      target = await oidc.buildEndSessionUrl(session.idt ? { idToken: session.idt } : {});
    } catch {
      // The IdP session may outlive this one; the local session still ends.
    }
  }
  const response = noStore(NextResponse.redirect(target, 303));
  const jar = responseJar(request, response);
  store.clearSession(jar);
  store.clearFlow(jar);
  response.cookies.set(ORG_COOKIE, '', {
    path: '/',
    maxAge: 0,
    expires: new Date(0),
    sameSite: 'lax',
  });
  return response;
}
