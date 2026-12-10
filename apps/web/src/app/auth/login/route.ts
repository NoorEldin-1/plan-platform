import { NextResponse, type NextRequest } from 'next/server';
import { handleLogin } from '../../../lib/auth/handlers';
import { getAuthRuntime } from '../../../lib/auth/server';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest): Promise<NextResponse> {
  let runtime;
  try {
    runtime = getAuthRuntime();
  } catch (error) {
    console.error(
      '[auth] sign-in is not configured:',
      error instanceof Error ? error.message : 'unknown error',
    );
    return NextResponse.redirect(new URL('/login?error=unavailable', request.nextUrl.origin), 303);
  }
  return handleLogin(request, runtime);
}
