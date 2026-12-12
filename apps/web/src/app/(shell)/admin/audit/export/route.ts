import { cookies } from 'next/headers';
import { NextResponse, type NextRequest } from 'next/server';
import { internalForwardHeaders } from '../../../../../lib/auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../../../../../lib/auth/server';
import { auditApiQuery, parseAuditFilters } from '../../../../../lib/audit-filters';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';

export const dynamic = 'force-dynamic';

/**
 * Audit CSV download: forwards the signed-in person's token to `GET /audit-logs/export` and streams the answer
 * through. The API owns authorization (`audit.export`), tenant scoping, the row cap and recording the export.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const session = await getSession();
  if (session.mock || !hasPermission(session.permissions, 'audit.export'))
    return new NextResponse(null, { status: 403 });
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) return new NextResponse(null, { status: 401 });

  const filters = parseAuditFilters(Object.fromEntries(request.nextUrl.searchParams));
  const query = new URLSearchParams(auditApiQuery(filters));
  let upstream: Response;
  try {
    upstream = await fetch(`${env.apiBaseUrl}/audit-logs/export${query.size ? `?${query}` : ''}`, {
      headers: {
        ...(await internalForwardHeaders(env)),
        authorization: `Bearer ${data.at}`,
        'x-org-id': session.organization.id,
        accept: 'text/csv',
      },
      cache: 'no-store',
    });
  } catch {
    return new NextResponse(null, { status: 503 });
  }
  if (!upstream.ok || !upstream.body) return new NextResponse(null, { status: upstream.status });
  const headers = new Headers({
    'content-type': 'text/csv; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  for (const h of ['content-disposition', 'x-export-truncated']) {
    const v = upstream.headers.get(h);
    if (v) headers.set(h, v);
  }
  return new Response(upstream.body, { status: 200, headers });
}
