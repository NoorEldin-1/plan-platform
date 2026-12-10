import { NextResponse, type NextRequest } from 'next/server';
import { RecordingJar, renewSession } from './lib/auth/proxy-session';
import { getAuthRuntime } from './lib/auth/server';
import { tryReadAuthEnv } from './lib/auth/env';

/**
 * Keeps the access token usable. Server components cannot write cookies, so renewal happens here, before
 * rendering: the new cookies are forwarded to the render (request) and to the browser (response).
 * It never decides access: pages and the API do that.
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  if (!tryReadAuthEnv()) return NextResponse.next();
  try {
    const { store, oidc } = getAuthRuntime();
    const jar = new RecordingJar((name) => request.cookies.get(name)?.value);
    await renewSession(jar, store, oidc);
    if (!jar.changed) return NextResponse.next();

    for (const { name, value } of jar.sets) request.cookies.set(name, value);
    for (const { name } of jar.deletes) request.cookies.delete(name);
    const response = NextResponse.next({ request });
    for (const { name, value, options } of jar.sets) response.cookies.set(name, value, options);
    for (const { name, options } of jar.deletes) {
      response.cookies.set(name, '', {
        ...options,
        httpOnly: true,
        sameSite: 'lax',
        maxAge: 0,
        expires: new Date(0),
      });
    }
    return response;
  } catch (error) {
    // A broken renewal must not take the whole site down; the page will treat the session as expired.
    console.error(
      '[auth] session renewal failed:',
      error instanceof Error ? error.message : 'unknown error',
    );
    return NextResponse.next();
  }
}

export const config = {
  // Pages and RSC requests only: not static assets, the health probe or the auth routes themselves.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|health|auth/|.*\\.[a-zA-Z0-9]+$).*)'],
};
