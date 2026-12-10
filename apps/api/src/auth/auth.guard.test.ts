import 'reflect-metadata';
import { type ExecutionContext, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { TokenVerificationError, type JwtVerifier, type VerifiedIdentity } from '@plan/auth';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { AuthGuard, extractBearerToken } from './auth.guard.js';
import { IdentityOnly, Public } from './decorators.js';
import type { IdentityService } from './identity.service.js';
import type { MembershipService } from './membership.service.js';

const ORG = '11111111-1111-4111-8111-111111111111';
const identity: VerifiedIdentity = {
  issuer: 'http://idp',
  subject: 's',
  emailVerified: true,
  claims: {},
};
const user = {
  id: '22222222-2222-4222-8222-222222222222',
  email: 'a@b.test',
  displayName: 'A',
  locale: 'en',
};

class Routes {
  @Public() open() {}
  @IdentityOnly() me() {}
  scoped() {}
}

function setup(verify: JwtVerifier['verify'] = async () => identity) {
  const verifier: JwtVerifier = { verify: vi.fn(verify) };
  const identities = { resolveUser: vi.fn(async () => user) } as unknown as IdentityService & {
    resolveUser: ReturnType<typeof vi.fn>;
  };
  const memberships = {
    loadActiveOrganization: vi.fn(async () => ({ organizationId: ORG, principal: {} })),
  } as unknown as MembershipService & { loadActiveOrganization: ReturnType<typeof vi.fn> };
  const guard = new AuthGuard(new Reflector(), verifier, identities, memberships);
  const run = (handler: () => void, headers: Record<string, string | string[]>) => {
    const req: Record<string, unknown> = { headers };
    const ctx = {
      getType: () => 'http',
      getHandler: () => handler,
      getClass: () => Routes,
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
    return { req, result: guard.canActivate(ctx) };
  };
  return { verifier, identities, memberships, run };
}

beforeAll(() => Logger.overrideLogger(false));

describe('extractBearerToken', () => {
  it('accepts exactly one Bearer credential', () => {
    expect(extractBearerToken({ headers: { authorization: 'Bearer abc.def.ghi' } })).toBe(
      'abc.def.ghi',
    );
    expect(extractBearerToken({ headers: { authorization: 'bearer abc' } })).toBe('abc');
  });
  it.each(['Bearer', 'Bearer ', 'Bearer  a', 'Bearer a b', 'Basic abc', 'abc', ''])(
    'rejects %j',
    (value) => {
      expect(extractBearerToken({ headers: { authorization: value } })).toBeUndefined();
    },
  );
  it('ignores a missing header', () => {
    expect(extractBearerToken({ headers: {} })).toBeUndefined();
  });
});

describe('AuthGuard', () => {
  it('lets @Public() routes through without touching the verifier', async () => {
    const s = setup();
    const { result } = s.run(Routes.prototype.open, {});
    await expect(result).resolves.toBe(true);
    expect(s.verifier.verify).not.toHaveBeenCalled();
  });

  it('401 without credentials, and never calls downstream services', async () => {
    const s = setup();
    await expect(s.run(Routes.prototype.scoped, { 'x-org-id': ORG }).result).rejects.toMatchObject({
      status: 401,
    });
    expect(s.identities.resolveUser).not.toHaveBeenCalled();
    expect(s.memberships.loadActiveOrganization).not.toHaveBeenCalled();
  });

  it('401 for any verification failure, 503 only for provider outages', async () => {
    for (const code of ['expired', 'invalid_signature', 'invalid_audience', 'malformed'] as const) {
      const s = setup(async () => {
        throw new TokenVerificationError(code, 'x');
      });
      await expect(
        s.run(Routes.prototype.me, { authorization: 'Bearer t' }).result,
      ).rejects.toMatchObject({ status: 401 });
    }
    const down = setup(async () => {
      throw new TokenVerificationError('provider_unavailable', 'x');
    });
    await expect(
      down.run(Routes.prototype.me, { authorization: 'Bearer t' }).result,
    ).rejects.toMatchObject({ status: 503 });
  });

  it('propagates unexpected verifier bugs instead of treating them as authentication failures', async () => {
    const s = setup(async () => {
      throw new Error('boom');
    });
    await expect(s.run(Routes.prototype.me, { authorization: 'Bearer t' }).result).rejects.toThrow(
      'boom',
    );
  });

  it('@IdentityOnly() resolves the user but never loads a membership', async () => {
    const s = setup();
    const { req, result } = s.run(Routes.prototype.me, {
      authorization: 'Bearer t',
      'x-org-id': ORG,
    });
    await expect(result).resolves.toBe(true);
    expect((req.auth as { user: unknown }).user).toEqual(user);
    expect(s.memberships.loadActiveOrganization).not.toHaveBeenCalled();
  });

  it('org-scoped routes need a single, valid X-Org-Id', async () => {
    const h = { authorization: 'Bearer t' };
    expect(
      await setup()
        .run(Routes.prototype.scoped, h)
        .result.catch((e) => e.status),
    ).toBe(400);
    expect(
      await setup()
        .run(Routes.prototype.scoped, { ...h, 'x-org-id': '' })
        .result.catch((e) => e.status),
    ).toBe(400);
    expect(
      await setup()
        .run(Routes.prototype.scoped, { ...h, 'x-org-id': 'nope' })
        .result.catch((e) => e.status),
    ).toBe(400);
    expect(
      await setup()
        .run(Routes.prototype.scoped, { ...h, 'x-org-id': [ORG, ORG] })
        .result.catch((e) => e.status),
    ).toBe(400);
  });

  it('normalises the organization id (case) before the membership lookup and attaches the result', async () => {
    const s = setup();
    const { req, result } = s.run(Routes.prototype.scoped, {
      authorization: 'Bearer t',
      'x-org-id': ORG.toUpperCase(),
    });
    await expect(result).resolves.toBe(true);
    expect(s.memberships.loadActiveOrganization).toHaveBeenCalledWith(user.id, ORG);
    expect(
      (req.auth as { organization: { organizationId: string } }).organization.organizationId,
    ).toBe(ORG);
  });

  it('refuses non-http contexts (sockets and queues must bring their own guard)', async () => {
    const s = setup();
    const guard = new AuthGuard(new Reflector(), s.verifier, s.identities, s.memberships);
    await expect(
      guard.canActivate({ getType: () => 'ws' } as unknown as ExecutionContext),
    ).resolves.toBe(false);
  });
});
