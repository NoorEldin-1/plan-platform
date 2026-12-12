import { cookies } from 'next/headers';
import { NextResponse, type NextRequest } from 'next/server';
import { getAuthRuntime, readOnlyJar } from '../../../lib/auth/server';
import { realtimeOrigin } from '../../../lib/notifications/realtime-origin';
import { getOptionalSession } from '../../../lib/session';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'cache-control': 'no-store' };

/**
 * Hands the signed-in page the short-lived access token the realtime socket authenticates with (the SAME bearer
 * token the REST API accepts). The token never sits in page HTML or storage: it is fetched on demand, for every
 * (re)connection. Same-origin requests only; the response carries no CORS headers, so other sites cannot read it.
 * Sessions without an API behind them (dev-tools mock) get 404 and simply run without realtime.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') {
    return NextResponse.json({ error: 'forbidden' }, { status: 403, headers: NO_STORE });
  }
  let runtime;
  try {
    runtime = getAuthRuntime();
  } catch {
    return NextResponse.json({ error: 'unavailable' }, { status: 404, headers: NO_STORE });
  }
  const session = await getOptionalSession();
  if (!session)
    return NextResponse.json({ error: 'unauthenticated' }, { status: 401, headers: NO_STORE });
  if (session.mock)
    return NextResponse.json({ error: 'no realtime' }, { status: 404, headers: NO_STORE });

  const data = await runtime.store.readSession(readOnlyJar(await cookies()));
  if (!data || data.atExp <= Math.floor(Date.now() / 1000)) {
    return NextResponse.json({ error: 'unauthenticated' }, { status: 401, headers: NO_STORE });
  }
  return NextResponse.json(
    {
      token: data.at,
      orgId: session.organization.id,
      url: realtimeOrigin(runtime.env.apiBaseUrl, process.env.REALTIME_URL),
      path: '/realtime',
    },
    { headers: NO_STORE },
  );
}
