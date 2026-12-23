import { NextResponse, type NextRequest } from 'next/server';
import { isUuid } from '../../../../lib/auth/api';
import { internalForwardHeaders } from '../../../../lib/auth/forward.server';
import { getAuthRuntime, requestJar } from '../../../../lib/auth/server';

export const dynamic = 'force-dynamic';

const TIMEOUT_MS = 10_000;
/** Stop reusing an address this long before it expires. */
const SPARE_S = 30;

const fail = (status: number) =>
  new NextResponse(null, { status, headers: { 'cache-control': 'no-store' } });

/**
 * A stable address for one file, for links and pictures: sends the browser to the short-lived address in the object
 * store. The API decides on every call whether this person may open the file and whether its malware scan was clean.
 */
export async function GET(
  request: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await ctx.params;
  const org = request.nextUrl.searchParams.get('org') ?? undefined;
  if (!isUuid(id) || !isUuid(org)) return fail(404);
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return fail(403);
  try {
    const runtime = getAuthRuntime();
    const data = await runtime.store.readSession(requestJar(request));
    if (!data) return fail(401);
    const res = await fetch(`${runtime.env.apiBaseUrl}/files/${id}/download`, {
      headers: {
        ...(await internalForwardHeaders(runtime.env)),
        authorization: `Bearer ${data.at}`,
        'x-org-id': org,
        accept: 'application/json',
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return fail(res.status);
    const link = (await res.json()) as { url: string; expiresAt: string };
    const seconds = Math.floor((Date.parse(link.expiresAt) - Date.now()) / 1000) - SPARE_S;
    return new NextResponse(null, {
      status: 302,
      headers: {
        location: link.url,
        // The picture is not asked for again while scrolling; another person on this browser asks anew.
        'cache-control': seconds > 0 ? `private, max-age=${seconds}` : 'no-store',
        vary: 'Cookie',
        'referrer-policy': 'no-referrer',
      },
    });
  } catch {
    return fail(503);
  }
}
