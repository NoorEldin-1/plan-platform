import { NextResponse, type NextRequest } from 'next/server';
import { tryReadAuthEnv } from '../../lib/auth/env';
import { isRegistrationEnabled } from '../../lib/auth/registration';

export const dynamic = 'force-dynamic';

/** The reference's /signup: Keycloak owns the registration form (themed like the rest of sign-in). */
export function GET(request: NextRequest): NextResponse {
  const origin = tryReadAuthEnv()?.appOrigin ?? request.nextUrl.origin;
  const target = isRegistrationEnabled() ? '/auth/login?step=register' : '/login';
  return NextResponse.redirect(new URL(target, origin), 303);
}
