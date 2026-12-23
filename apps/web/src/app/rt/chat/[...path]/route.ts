import { NextResponse, type NextRequest } from 'next/server';
import { isUuid } from '../../../../lib/auth/api';
import { internalForwardHeaders } from '../../../../lib/auth/forward.server';
import { getAuthRuntime, requestJar } from '../../../../lib/auth/server';
import { isChatCall } from '../../../../lib/chat/paths';

export const dynamic = 'force-dynamic';

const MAX_BODY = 256 * 1024;
const TIMEOUT_MS = 10_000;
/** A model may write the summary. */
const SUMMARY_TIMEOUT_MS = 45_000;
const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

const fail = (status: number, code: string, message: string) =>
  NextResponse.json({ error: { code, message } }, { status, headers: HEADERS });

/**
 * The browser's path to the chat API. Server actions run one after the other, which a chat cannot afford; this handler
 * runs in parallel and adds a single hop. It attaches the session's token (the browser never sees it) and forwards;
 * the API checks the membership in `x-org-id`, the feature flag and the access to every conversation. State-changing
 * calls are refused by the proxy unless they come from this site.
 */
async function forward(
  request: NextRequest,
  ctx: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const path = (await ctx.params).path.join('/');
  if (!isChatCall(request.method, path)) return fail(404, 'NOT_FOUND', 'Not found');
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none')
    return fail(403, 'FORBIDDEN', 'Cross-site request refused');
  const org = request.headers.get('x-org-id') ?? undefined;
  if (!isUuid(org)) return fail(400, 'VALIDATION_FAILED', 'An organization is required');

  let runtime;
  try {
    runtime = getAuthRuntime();
  } catch {
    return fail(401, 'UNAUTHENTICATED', 'Authentication required');
  }
  const data = await runtime.store.readSession(requestJar(request));
  if (!data) return fail(401, 'UNAUTHENTICATED', 'Authentication required');

  const body = request.method === 'GET' ? undefined : await request.text();
  if (body && body.length > MAX_BODY) return fail(413, 'TOO_LARGE', 'The message is too long');
  let upstream: Response;
  try {
    upstream = await fetch(
      `${runtime.env.apiBaseUrl}/chat/${path.toLowerCase()}${request.nextUrl.search}`,
      {
        method: request.method,
        headers: {
          ...(await internalForwardHeaders(runtime.env)),
          authorization: `Bearer ${data.at}`,
          'x-org-id': org,
          accept: 'application/json',
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body } : {}),
        cache: 'no-store',
        signal: AbortSignal.timeout(path.endsWith('/summary') ? SUMMARY_TIMEOUT_MS : TIMEOUT_MS),
      },
    );
  } catch {
    return fail(503, 'UNAVAILABLE', 'The API is unreachable');
  }
  if (upstream.status === 204) return new Response(null, { status: 204, headers: HEADERS });
  return new Response(await upstream.arrayBuffer(), {
    status: upstream.status,
    headers: { ...HEADERS, 'content-type': 'application/json; charset=utf-8' },
  });
}

export { forward as DELETE, forward as GET, forward as PATCH, forward as POST };
