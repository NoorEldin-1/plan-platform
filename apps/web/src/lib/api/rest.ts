import { OrgApiError, type OrgTransport } from './org';

/** Shared JSON call helper of the small REST clients (goals, knowledge): non-2xx becomes an {@link OrgApiError}. */
export function makeCall(transport: OrgTransport) {
  return async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res =
      body === undefined
        ? await transport.request(method, path)
        : await transport.request(method, path, body);
    if (res.status >= 200 && res.status < 300) return res.body as T;
    const e = (
      res.body as { error?: { code?: string; message?: string; details?: unknown } } | undefined
    )?.error;
    throw new OrgApiError(
      res.status,
      e?.code ?? `HTTP_${res.status}`,
      e?.message ?? 'Request failed',
      e?.details,
    );
  };
}

/** Query string of the defined, non-empty values (`''` when none). */
export function qs(params: Record<string, string | number | undefined | null>): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params))
    if (v !== undefined && v !== null && v !== '') u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : '';
}
