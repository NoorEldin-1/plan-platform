/** The two public calls behind an unsubscribe link (pure module: the fetch implementation is injected). */
const CATEGORIES = [
  'approval',
  'mention',
  'task',
  'chat',
  'deadline',
  'publish',
  'system',
] as const;
/** The categories that can be turned off, as `notifications.prefLabel` names them. */
export type UnsubscribeCategory = (typeof CATEGORIES)[number];

export type UnsubscribeResult =
  { kind: 'ok'; category: UnsubscribeCategory } | { kind: 'invalid' } | { kind: 'unavailable' };

const TIMEOUT_MS = 10_000;

export async function callUnsubscribe(
  baseUrl: string,
  method: 'GET' | 'POST',
  token: string,
  /** Server-to-API forwarding headers (visitor address + internal secret); see lib/auth/forward.ts. */
  forward: Record<string, string> = {},
  fetchImpl: typeof fetch = fetch,
): Promise<UnsubscribeResult> {
  try {
    const res = await fetchImpl(
      `${baseUrl}/notifications/unsubscribe?token=${encodeURIComponent(token)}`,
      {
        method,
        headers: { ...forward, accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    if (res.status === 400) return { kind: 'invalid' };
    if (!res.ok) return { kind: 'unavailable' };
    const { category } = (await res.json()) as { category?: unknown };
    const known = CATEGORIES.find((c) => c === category);
    return known ? { kind: 'ok', category: known } : { kind: 'unavailable' };
  } catch {
    return { kind: 'unavailable' };
  }
}
