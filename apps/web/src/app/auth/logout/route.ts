import { NextResponse, type NextRequest } from 'next/server';
import { handleLogout } from '../../../lib/auth/handlers';
import { getAuthRuntime } from '../../../lib/auth/server';

export const dynamic = 'force-dynamic';

/** POST only: a GET that signs you out would be a CSRF/prefetch hazard. */
export async function POST(request: NextRequest): Promise<NextResponse> {
  let runtime;
  try {
    runtime = getAuthRuntime();
  } catch {
    return NextResponse.redirect(new URL('/login', request.nextUrl.origin), 303);
  }
  return handleLogout(request, runtime);
}
