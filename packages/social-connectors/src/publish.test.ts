import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RETRY_POLICY,
  IdempotencyKeyReuseError,
  InMemoryAttemptStore,
  backoffMs,
  payloadHash,
  publishIdempotent,
  reconcileAttempt,
  resolveManually,
  type PublishDeps,
} from './publish.js';
import { InMemoryTokenAccounts, TokenManager } from './tokens.js';
import type { ProviderAdapter, PublishOutcome, PublishRequest, ReconcileOutcome } from './types.js';

const NOW = new Date('2026-06-01T10:00:00Z');
const req: PublishRequest = { idempotencyKey: 'k1', text: 'hello', media: [] };
const account = { accountId: 'a1', accountType: 'test', scopes: ['publish'] };

function rig(script: PublishOutcome[], reconcile: ReconcileOutcome[] = []) {
  const accounts = new InMemoryTokenAccounts();
  accounts.set('a1', {
    status: 'connected',
    accessToken: 'tok',
    refreshToken: 'rt',
    expiresAt: new Date(NOW.getTime() + 3_600_000),
  });
  const calls = { publish: 0, reconcile: 0 };
  const adapter = {
    validate: (_t: string, _s: readonly string[], r: PublishRequest) =>
      r.text === 'BAD' ? { ok: false, issues: [{ code: 'bad_text', message: 'x' }] } : { ok: true },
    publish: async () => {
      calls.publish += 1;
      const o = script.shift();
      if (!o) throw new Error('script exhausted');
      return o;
    },
    reconcile: async () => {
      calls.reconcile += 1;
      return reconcile.shift() ?? ({ status: 'unknown' } as ReconcileOutcome);
    },
  } as unknown as ProviderAdapter;
  const store = new InMemoryAttemptStore();
  let clock = NOW.getTime();
  const deps: PublishDeps = {
    store,
    adapter,
    tokens: new TokenManager({ lock: accounts, now: () => clock }),
    now: () => new Date(clock),
    policy: { ...DEFAULT_RETRY_POLICY, random: () => 0.5 },
  };
  return { deps, store, calls, accounts, advance: (ms: number) => (clock += ms) };
}

describe('publishIdempotent', () => {
  it('publishes once and replays the stored result without resending', async () => {
    const r = rig([{ status: 'published', providerPostId: 'p1', url: 'u' }]);
    const first = await publishIdempotent(r.deps, account, req);
    expect(first).toMatchObject({
      kind: 'published',
      record: { providerPostId: 'p1', attemptCount: 1 },
    });
    const again = await publishIdempotent(r.deps, account, req);
    expect(again).toMatchObject({ kind: 'published', record: { providerPostId: 'p1' } });
    expect(r.calls.publish).toBe(1);
  });

  it('concurrent duplicates send once', async () => {
    const r = rig([{ status: 'published', providerPostId: 'p1' }]);
    const out = await Promise.all([
      publishIdempotent(r.deps, account, req),
      publishIdempotent(r.deps, account, req),
    ]);
    expect(r.calls.publish).toBe(1);
    expect(out.map((o) => o.kind).sort()).toEqual(['in_flight_elsewhere', 'published']);
  });

  it('rejects the same key with a different payload', async () => {
    const r = rig([{ status: 'published', providerPostId: 'p1' }]);
    await publishIdempotent(r.deps, account, req);
    await expect(
      publishIdempotent(r.deps, account, { ...req, text: 'changed' }),
    ).rejects.toBeInstanceOf(IdempotencyKeyReuseError);
  });

  it('transient failure retries with backoff, then succeeds with the same key', async () => {
    const r = rig([
      { status: 'transient_failure', code: 'http_503' },
      { status: 'published', providerPostId: 'p1' },
    ]);
    const first = await publishIdempotent(r.deps, account, req);
    if (first.kind !== 'retry') throw new Error(first.kind);
    expect(first.retryAfter.getTime()).toBeGreaterThan(NOW.getTime());
    expect((await publishIdempotent(r.deps, account, req)).kind).toBe('retry');
    expect(r.calls.publish).toBe(1);
    r.advance(first.retryAfter.getTime() - NOW.getTime());
    const second = await publishIdempotent(r.deps, account, req);
    expect(second).toMatchObject({ kind: 'published', record: { attemptCount: 2 } });
  });

  it('rate limit honors the provider hint as a floor', async () => {
    const r = rig([{ status: 'rate_limited', retryAfterMs: 900_000 }]);
    const out = await publishIdempotent(r.deps, account, req);
    if (out.kind !== 'retry') throw new Error(out.kind);
    expect(out.retryAfter.getTime() - NOW.getTime()).toBeGreaterThanOrEqual(900_000);
    expect(out.record.lastErrorCode).toBe('rate_limited');
  });

  it('gives up after the bounded number of attempts', async () => {
    const r = rig(
      Array.from(
        { length: 3 },
        () => ({ status: 'transient_failure', code: 'x' }) as PublishOutcome,
      ),
    );
    r.deps.policy = { ...DEFAULT_RETRY_POLICY, maxAttempts: 3, random: () => 0 };
    let last;
    for (let i = 0; i < 3; i += 1) {
      last = await publishIdempotent(r.deps, account, req);
      r.advance(10 * 3_600_000);
    }
    expect(last).toMatchObject({ kind: 'failed', record: { lastErrorCode: 'retries_exhausted' } });
  });

  it('uncertain result goes to reconciliation and is never resent', async () => {
    const r = rig([{ status: 'uncertain' }, { status: 'published', providerPostId: 'dup' }]);
    expect((await publishIdempotent(r.deps, account, req)).kind).toBe('reconciliation_required');
    r.advance(10 * 3_600_000);
    expect((await publishIdempotent(r.deps, account, req)).kind).toBe('reconciliation_required');
    expect(r.calls.publish).toBe(1);
  });

  it('an adapter that throws is treated as uncertain, not failed', async () => {
    const r = rig([]);
    expect((await publishIdempotent(r.deps, account, req)).kind).toBe('reconciliation_required');
  });

  it('invalid content fails without a send; a provider rejection is an actionable failure', async () => {
    const r = rig([{ status: 'invalid_content', code: 'rejected', message: 'm' }]);
    expect(
      await publishIdempotent(r.deps, account, { ...req, idempotencyKey: 'k2', text: 'BAD' }),
    ).toMatchObject({ kind: 'failed', record: { lastErrorCode: 'bad_text' } });
    expect(r.calls.publish).toBe(0);
    expect(await publishIdempotent(r.deps, account, req)).toMatchObject({
      kind: 'failed',
      record: { lastErrorCode: 'rejected' },
    });
  });

  it('revocation fails closed: reauthorization required, later sends are blocked before the provider', async () => {
    const r = rig([{ status: 'revoked' }, { status: 'published', providerPostId: 'p' }]);
    expect((await publishIdempotent(r.deps, account, req)).kind).toBe('reauthorization_required');
    expect(r.accounts.tokens.get('a1')?.status).toBe('reauthorization_required');
    const again = await publishIdempotent(r.deps, account, req);
    expect(again.kind).toBe('reauthorization_required');
    expect(r.calls.publish).toBe(1);
  });

  it('a disconnected account never sends', async () => {
    const r = rig([{ status: 'published', providerPostId: 'p' }]);
    r.accounts.set('a1', { status: 'disconnected', accessToken: 'x' });
    expect((await publishIdempotent(r.deps, account, req)).kind).toBe('disconnected');
    expect(r.calls.publish).toBe(0);
  });

  it('async publish is pending until reconciled', async () => {
    const r = rig(
      [{ status: 'pending', providerJobId: 'j1' }],
      [{ status: 'published', providerPostId: 'p9' }],
    );
    expect((await publishIdempotent(r.deps, account, req)).kind).toBe('pending');
    expect(await reconcileAttempt(r.deps, 'a1', 'k1')).toMatchObject({
      kind: 'published',
      record: { providerPostId: 'p9' },
    });
  });
});

describe('reconcile', () => {
  const uncertain = async (reconcile: ReconcileOutcome[]) => {
    const r = rig(
      [{ status: 'uncertain' }, { status: 'published', providerPostId: 'p2' }],
      reconcile,
    );
    await publishIdempotent(r.deps, account, req);
    return r;
  };

  it('found at the provider: published, never resent', async () => {
    const r = await uncertain([{ status: 'published', providerPostId: 'p1' }]);
    expect(await reconcileAttempt(r.deps, 'a1', 'k1')).toMatchObject({
      kind: 'published',
      record: { providerPostId: 'p1' },
    });
    expect((await publishIdempotent(r.deps, account, req)).kind).toBe('published');
    expect(r.calls.publish).toBe(1);
  });

  it('positively not found: safe to resend with the same key', async () => {
    const r = await uncertain([{ status: 'not_found' }]);
    expect((await reconcileAttempt(r.deps, 'a1', 'k1')).kind).toBe('safe_to_resend');
    expect(await publishIdempotent(r.deps, account, req)).toMatchObject({
      kind: 'published',
      record: { providerPostId: 'p2', attemptCount: 2 },
    });
  });

  it('unknown lookup keeps it in reconciliation', async () => {
    const r = await uncertain([{ status: 'unknown' }]);
    expect((await reconcileAttempt(r.deps, 'a1', 'k1')).kind).toBe('still_unknown');
    expect((await r.store.get('a1', 'k1'))?.status).toBe('reconciliation_required');
  });

  it('is not applicable to settled attempts', async () => {
    const r = rig([{ status: 'published', providerPostId: 'p' }]);
    await publishIdempotent(r.deps, account, req);
    expect((await reconcileAttempt(r.deps, 'a1', 'k1')).kind).toBe('not_applicable');
    expect((await reconcileAttempt(r.deps, 'a1', 'zzz')).kind).toBe('not_applicable');
  });

  it('manual resolution only applies to reconciliation_required', async () => {
    const r = await uncertain([]);
    expect(
      await resolveManually(r.store, 'a1', 'nope', { outcome: 'not_published' }),
    ).toBeUndefined();
    expect(
      await resolveManually(r.store, 'a1', 'k1', { outcome: 'published', providerPostId: 'm1' }),
    ).toMatchObject({ status: 'published', providerPostId: 'm1' });
    expect(
      await resolveManually(r.store, 'a1', 'k1', { outcome: 'not_published' }),
    ).toBeUndefined();
  });
});

describe('backoff', () => {
  const p = { ...DEFAULT_RETRY_POLICY, random: () => 0 };
  it('grows exponentially, is capped, jittered, and floored by the hint', () => {
    expect(backoffMs(1, p)).toBe(15_000);
    expect(backoffMs(2, p)).toBe(30_000);
    expect(backoffMs(50, p)).toBe(p.maxDelayMs / 2);
    expect(backoffMs(1, { ...p, random: () => 0.999 })).toBeGreaterThan(29_000);
    expect(backoffMs(1, p, 120_000)).toBe(120_000);
  });
});

describe('claim lease (crash after claim)', () => {
  const crashed = async () => {
    const r = rig(
      [{ status: 'published', providerPostId: 'p-late' }],
      [{ status: 'published', providerPostId: 'p-found' }],
    );
    // The worker claimed the key and died before any result was stored.
    await r.store.claim('a1', 'k1', payloadHash(req), NOW);
    return r;
  };

  it('a live claim inside the lease is left alone', async () => {
    const r = await crashed();
    r.advance(60_000);
    expect((await publishIdempotent(r.deps, account, req)).kind).toBe('in_flight_elsewhere');
    expect(r.calls.publish).toBe(0);
  });

  it('an expired claim goes to reconciliation_required, never back to retryable, and nothing is resent', async () => {
    const r = await crashed();
    r.advance(10 * 60_000);
    const out = await publishIdempotent(r.deps, account, req);
    expect(out).toMatchObject({
      kind: 'reconciliation_required',
      record: { status: 'reconciliation_required', lastErrorCode: 'lease_expired' },
    });
    expect(r.calls.publish).toBe(0);
    r.advance(10 * 3_600_000);
    expect((await publishIdempotent(r.deps, account, req)).kind).toBe('reconciliation_required');
    expect(r.calls.publish).toBe(0);
  });

  it('reconcile accepts a stale in_flight row directly', async () => {
    const r = await crashed();
    r.advance(10 * 60_000);
    expect(await reconcileAttempt(r.deps, 'a1', 'k1')).toMatchObject({
      kind: 'published',
      record: { providerPostId: 'p-found' },
    });
  });

  it('manual resolution accepts a stale in_flight row, but not a live one', async () => {
    const r = await crashed();
    const at = (): Date => new Date(NOW.getTime() + 60_000);
    expect(
      await resolveManually(r.store, 'a1', 'k1', { outcome: 'not_published' }, at),
    ).toBeUndefined();
    const later = (): Date => new Date(NOW.getTime() + 10 * 60_000);
    expect(
      await resolveManually(
        r.store,
        'a1',
        'k1',
        { outcome: 'published', providerPostId: 'm' },
        later,
      ),
    ).toMatchObject({ status: 'published' });
  });

  it('a store failure after the provider answered is recovered through the lease', async () => {
    const r = rig([{ status: 'published', providerPostId: 'p1' }]);
    const real = r.store.update.bind(r.store);
    r.store.update = async () => {
      throw new Error('db blip');
    };
    await expect(publishIdempotent(r.deps, account, req)).rejects.toThrow('db blip');
    r.store.update = real;
    r.advance(10 * 60_000);
    expect((await publishIdempotent(r.deps, account, req)).kind).toBe('reconciliation_required');
    expect(r.calls.publish).toBe(1);
  });
});

describe('fenced writes (a late worker never overwrites a newer state)', () => {
  /** A provider call that only answers when released, so the test can act while the send is in flight. */
  function slowRig() {
    const r = rig([]);
    let release: (o: PublishOutcome) => void = () => undefined;
    (r.deps.adapter as { publish: unknown }).publish = () =>
      new Promise<PublishOutcome>((resolve) => {
        release = resolve;
      });
    return { ...r, release: (o: PublishOutcome) => release(o) };
  }
  const tick = () => new Promise((res) => setTimeout(res, 0));

  it('a send that outlived its lease does not overwrite reconciliation_required: it reports superseded', async () => {
    const r = slowRig();
    const sending = publishIdempotent(r.deps, account, req);
    await tick();
    r.advance(10 * 60_000);
    await r.store.expireLease('a1', 'k1', new Date(NOW.getTime() + 10 * 60_000), 5 * 60_000);
    r.release({ status: 'transient_failure', code: 'x' });
    const out = await sending;
    expect(out).toMatchObject({
      kind: 'superseded',
      record: { status: 'reconciliation_required', lastErrorCode: 'lease_expired' },
    });
    expect((await r.store.get('a1', 'k1'))?.status).toBe('reconciliation_required');
  });

  it('a manual resolution made after the lease expired survives the late write', async () => {
    const r = slowRig();
    const sending = publishIdempotent(r.deps, account, req);
    await tick();
    r.advance(10 * 60_000);
    const resolved = await resolveManually(
      r.store,
      'a1',
      'k1',
      { outcome: 'published', providerPostId: 'seen-by-a-person' },
      () => new Date(NOW.getTime() + 10 * 60_000),
    );
    expect(resolved?.status).toBe('published');
    r.release({ status: 'uncertain' });
    expect((await sending).kind).toBe('superseded');
    expect(await r.store.get('a1', 'k1')).toMatchObject({
      status: 'published',
      providerPostId: 'seen-by-a-person',
      lastErrorCode: 'manually_resolved',
    });
  });

  it('a reclaim gives the new send a new fence: the previous claim can no longer write', async () => {
    const store = new InMemoryAttemptStore();
    const first = await store.claim('a1', 'k', 'h', NOW);
    await store.update(
      'a1',
      'k',
      { status: 'retryable', retryAfter: NOW },
      { status: 'in_flight', claimedAt: first.record.claimedAt! },
    );
    const later = new Date(NOW.getTime() + 1000);
    const second = await store.claim('a1', 'k', 'h', later);
    expect(second.claimed).toBe(true);
    await expect(
      store.update(
        'a1',
        'k',
        { status: 'failed' },
        { status: 'in_flight', claimedAt: first.record.claimedAt! },
      ),
    ).rejects.toThrow(/changed since it was claimed/);
    expect((await store.get('a1', 'k'))?.status).toBe('in_flight');
  });

  it('reconcile passes the sent text (also an empty caption) and the claim time to the provider lookup', async () => {
    const r = rig([{ status: 'uncertain' }], [{ status: 'published', metricsLinkPending: true }]);
    const seen: unknown[] = [];
    const orig = r.deps.adapter.reconcile.bind(r.deps.adapter);
    (r.deps.adapter as { reconcile: unknown }).reconcile = (t: string, input: unknown) => {
      seen.push(input);
      return orig(t, input as never);
    };
    await publishIdempotent(r.deps, account, { ...req, text: '' });
    const out = await reconcileAttempt(r.deps, 'a1', 'k1', { text: '' });
    expect(seen[0]).toMatchObject({ idempotencyKey: 'k1', text: '', attemptedAt: NOW });
    expect(out).toMatchObject({
      kind: 'published',
      record: { status: 'published', lastErrorCode: 'metrics_link_pending' },
    });
  });
});

describe('payload hash and media identity', () => {
  const img = (url: string, identity?: string): PublishRequest['media'][number] => ({
    kind: 'image',
    url,
    mimeType: 'image/png',
    sizeBytes: 10,
    ...(identity !== undefined ? { identity } : {}),
  });
  const req = (media: PublishRequest['media']): PublishRequest => ({
    idempotencyKey: 'k',
    text: 'hi',
    media,
  });

  it('ignores the (signed, per-run) URL when the media carry a stable identity', () => {
    const a = payloadHash(req([img('https://s3/x?X-Amz-Signature=1', 'v1:aaa')]));
    const b = payloadHash(req([img('https://s3/x?X-Amz-Signature=2', 'v1:aaa')]));
    expect(a).toBe(b);
  });

  it('different bytes (identity) are a different payload', () => {
    const a = payloadHash(req([img('https://s3/x', 'v1:aaa')]));
    const b = payloadHash(req([img('https://s3/x', 'v1:bbb')]));
    expect(a).not.toBe(b);
  });

  it('without an identity the URL still counts', () => {
    expect(payloadHash(req([img('https://a')]))).not.toBe(payloadHash(req([img('https://b')])));
  });

  it('a retried media send with a fresh signed URL is not refused as a key reuse', async () => {
    const store = new InMemoryAttemptStore();
    const first = req([img('https://s3/x?sig=1', 'v1:aaa')]);
    const again = req([img('https://s3/x?sig=2', 'v1:aaa')]);
    await store.claim('a1', 'k', payloadHash(first), NOW);
    await store.update('a1', 'k', { status: 'retryable', retryAfter: NOW });
    const second = await store.claim('a1', 'k', payloadHash(again), NOW);
    expect(second.claimed).toBe(true);
    // what publishIdempotent compares before it claims: the stored hash equals the hash of the resend
    expect(second.record.payloadHash).toBe(payloadHash(again));
  });
});
