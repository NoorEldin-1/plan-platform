import type { OidcClient } from '@plan/auth';
import type { CookieJar, CookieOptions } from './cookies';
import { refreshIfNeeded, type RefreshOutcome } from './refresh';
import type { SessionStore } from './session-store';

/** A jar that records writes so they can be replayed onto both the forwarded request and the response. */
export class RecordingJar implements CookieJar {
  readonly sets: { name: string; value: string; options: CookieOptions }[] = [];
  readonly deletes: { name: string; options: Pick<CookieOptions, 'path' | 'secure'> }[] = [];
  constructor(private readonly read: (name: string) => string | undefined) {}

  get(name: string): string | undefined {
    if (this.deletes.some((d) => d.name === name)) return undefined;
    return this.sets.findLast((s) => s.name === name)?.value ?? this.read(name);
  }
  set(name: string, value: string, options: CookieOptions): void {
    this.sets.push({ name, value, options });
  }
  delete(name: string, options: Pick<CookieOptions, 'path' | 'secure'>): void {
    this.deletes.push({ name, options });
  }
  get changed(): boolean {
    return this.sets.length > 0 || this.deletes.length > 0;
  }
}

const inflight = new Map<string, Promise<RefreshOutcome>>();

/**
 * Renews the session's tokens when they are about to expire (called by the proxy, the only place that can
 * both read and write cookies before a page renders). Concurrent requests carrying the same refresh token
 * share one IdP call. Writes land in `jar`; the return value tells what happened.
 */
export async function renewSession(
  jar: RecordingJar,
  store: SessionStore,
  oidc: Pick<OidcClient, 'refresh'>,
): Promise<'none' | 'fresh' | 'refreshed' | 'ended' | 'unavailable'> {
  const session = await store.readSession(jar);
  if (!session) return 'none';
  const key = `${session.sid}:${session.rt ?? ''}`;
  let pending = inflight.get(key);
  if (!pending) {
    pending = refreshIfNeeded(session, oidc, store).finally(() => inflight.delete(key));
    inflight.set(key, pending);
  }
  const outcome = await pending;
  if (outcome.kind === 'refreshed') await store.writeSession(jar, outcome.session);
  else if (outcome.kind === 'ended') store.clearSession(jar);
  return outcome.kind;
}
