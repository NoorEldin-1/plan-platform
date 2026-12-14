import { NextResponse, type NextRequest } from 'next/server';
import { tryReadAuthEnv } from '../../lib/auth/env';

export const dynamic = 'force-dynamic';

/** The reference's /signup: Keycloak owns the registration form (themed like the rest of sign-in). */
export function GET(request: NextRequest): NextResponse {
  const origin = tryReadAuthEnv()?.appOrigin ?? request.nextUrl.origin;
  return NextResponse.redirect(new URL('/auth/login?step=register', origin), 303);
}
