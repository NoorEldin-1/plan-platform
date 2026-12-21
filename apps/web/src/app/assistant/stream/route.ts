import { NextResponse, type NextRequest } from 'next/server';
import { passesCsrf } from '../../../lib/auth/csrf';
import { internalForwardHeaders } from '../../../lib/auth/forward.server';
import { getAuthRuntime, requestJar } from '../../../lib/auth/server';
import { getSession } from '../../../lib/session';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BODY = 16_384;

const fail = (status: number, code: string, message: string) =>
  NextResponse.json(
    { error: { code, message } },
    { status, headers: { 'cache-control': 'no-store' } },
  );

/**
 * One assistant turn: forwards the signed-in person's message to `POST /ai/agent/conversations/:id/messages` and
 * streams the server-sent events back unchanged. CSRF-checked (same origin + per-session token). The API owns
 * authorization, the feature flags, the daily cap and every tool permission.
 */
export async function POST(request: NextRequest): Promise<Response> {
  const session = await getSession();
  if (session.mock) return fail(401, 'UNAUTHENTICATED', 'Authentication required');
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(requestJar(request));
  if (!data) return fail(401, 'UNAUTHENTICATED', 'Authentication required');
  const ok = passesCsrf({
    req: request,
    appOrigin: env.appOrigin,
    secret: env.sessionSecret,
    sessionId: data.sid,
    token: request.headers.get('x-csrf-token'),
  });
  if (!ok) return fail(403, 'CSRF_FAILED', 'The request could not be verified');

  const raw = await request.text();
  if (raw.length > MAX_BODY) return fail(413, 'TOO_LARGE', 'The message is too long');
  let body: { conversationId?: unknown; text?: unknown; locale?: unknown; context?: unknown };
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    return fail(400, 'VALIDATION_FAILED', 'Invalid request');
  }
  if (typeof body.conversationId !== 'string' || !UUID.test(body.conversationId))
    return fail(400, 'VALIDATION_FAILED', 'Invalid conversation');

  let upstream: Response;
  try {
    upstream = await fetch(
      `${env.apiBaseUrl}/ai/agent/conversations/${body.conversationId}/messages`,
      {
        method: 'POST',
        headers: {
          ...(await internalForwardHeaders(env)),
          authorization: `Bearer ${data.at}`,
          'x-org-id': session.organization.id,
          'content-type': 'application/json',
          accept: 'text/event-stream',
        },
        body: JSON.stringify({ text: body.text, locale: body.locale, context: body.context }),
        cache: 'no-store',
        // not tied to the browser request: a tab closed mid-send must not cancel the message before the API saves it
      },
    );
  } catch {
    return fail(503, 'UNAVAILABLE', 'The assistant is unreachable');
  }
  if (!upstream.ok || !upstream.body) {
    const text = await upstream.text().catch(() => '');
    return new NextResponse(text || null, {
      status: upstream.status,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  }
  return new Response(upstream.body, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
      'x-content-type-options': 'nosniff',
    },
  });
}
