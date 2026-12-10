import { NextResponse, type NextRequest } from 'next/server';
import { handleCallback } from '../../../lib/auth/handlers';
import { getAuthRuntime } from '../../../lib/auth/server';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest): Promise<NextResponse> {
  let runtime;
  try {
    runtime = getAuthRuntime();
  } catch {
    return NextResponse.redirect(new URL('/login?error=unavailable', request.nextUrl.origin), 303);
  }
  return handleCallback(request, runtime);
}
