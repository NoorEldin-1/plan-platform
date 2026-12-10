import 'reflect-metadata';
import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { ClientIpResolver } from '../../common/client-ip.js';
import { InMemoryInviteRateLimiter, InviteThrottleGuard } from './invite-throttle.js';

describe('InMemoryInviteRateLimiter', () => {
  it('allows up to the limit per window, then blocks with a retry hint', () => {
    let t = 1_000_000;
    const limiter = new InMemoryInviteRateLimiter(3, 60_000, () => t);
    expect([1, 2, 3].map(() => limiter.consume('a').allowed)).toEqual([true, true, true]);
    const blocked = limiter.consume('a');
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(60);
    t += 30_000;
    expect(limiter.consume('a').retryAfterSeconds).toBe(30);
    expect(limiter.consume('b').allowed).toBe(true); // keys are independent
  });

  it('starts a new window after it elapses', () => {
    let t = 0;
    const limiter = new InMemoryInviteRateLimiter(1, 1000, () => t);
    expect(limiter.consume('a').allowed).toBe(true);
    expect(limiter.consume('a').allowed).toBe(false);
    t = 1000;
    expect(limiter.consume('a').allowed).toBe(true);
  });
});

function ctx(req: object, headers: Record<string, string>): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => ({ setHeader: (k: string, v: string) => (headers[k] = v) }),
    }),
  } as unknown as ExecutionContext;
}

describe('InviteThrottleGuard', () => {
  const SECRET = 'internal-proxy-secret-0123456789-abcdef';
  const allow = { allowed: true, retryAfterSeconds: 0 };
  const sock = (remoteAddress: string) => ({ socket: { remoteAddress } });

  it('keys anonymous callers by the forwarded visitor address, but only with the internal secret', async () => {
    const seen: string[] = [];
    const guard = new InviteThrottleGuard(
      { consume: (k) => (seen.push(k), allow) },
      new ClientIpResolver(SECRET),
    );
    const trusted = { 'x-internal-proxy-secret': SECRET, 'x-plan-client-ip': '203.0.113.9' };
    await guard.canActivate(ctx({ ...sock('10.0.0.5'), headers: trusted }, {}));
    await guard.canActivate(
      ctx({ ...sock('10.0.0.5'), headers: { 'x-plan-client-ip': '198.51.100.1' } }, {}),
    );
    await guard.canActivate(
      ctx(
        {
          ...sock('10.0.0.5'),
          headers: { 'x-plan-client-ip': '203.0.113.9', 'x-internal-proxy-secret': 'wrong' },
        },
        {},
      ),
    );
    expect(seen).toEqual([
      'invite-token:203.0.113.9',
      'invite-token:10.0.0.5',
      'invite-token:10.0.0.5',
    ]);
  });

  it('answers 429 with Retry-After once the limiter says no, keyed by user when signed in', async () => {
    const seen: string[] = [];
    const guard = new InviteThrottleGuard(
      {
        consume: (key) => {
          seen.push(key);
          return seen.length > 2
            ? { allowed: false, retryAfterSeconds: 42 }
            : { allowed: true, retryAfterSeconds: 0 };
        },
      },
      new ClientIpResolver(),
    );
    const headers: Record<string, string> = {};
    await expect(guard.canActivate(ctx(sock('1.2.3.4'), headers))).resolves.toBe(true);
    await expect(
      guard.canActivate(ctx({ ...sock('1.2.3.4'), auth: { user: { id: 'u1' } } }, headers)),
    ).resolves.toBe(true);
    await expect(guard.canActivate(ctx(sock('1.2.3.4'), headers))).rejects.toMatchObject({
      status: 429,
    });
    expect(headers['Retry-After']).toBe('42');
    expect(seen).toEqual(['invite-token:1.2.3.4', 'invite-token:u1', 'invite-token:1.2.3.4']);
  });
});
