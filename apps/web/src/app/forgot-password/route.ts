import { NextResponse, type NextRequest } from 'next/server';
import { tryReadAuthEnv } from '../../lib/auth/env';

export const dynamic = 'force-dynamic';

/** The reference's /forgot-password: Keycloak owns the form (themed like the rest of sign-in), so go straight to it. */
export function GET(request: NextRequest): NextResponse {
  const origin = tryReadAuthEnv()?.appOrigin ?? request.nextUrl.origin;
  return NextResponse.redirect(new URL('/auth/login?step=reset', origin), 303);
}
