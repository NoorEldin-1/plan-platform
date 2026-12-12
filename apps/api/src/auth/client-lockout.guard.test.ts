import 'reflect-metadata';
import { type ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { ClientLockoutGuard, PORTAL_ONLY, STAFF_ONLY } from './client-lockout.guard.js';
import { IdentityOnly, PortalRoute, Public } from './decorators.js';

class Routes {
  internal() {}
  @PortalRoute() portal() {}
  @Public() open() {}
  @IdentityOnly() me() {}
}

const principal = (membershipType: 'internal' | 'client') => ({ membershipType });

function run(
  handler: () => void,
  auth: { organization?: { principal: ReturnType<typeof principal> } } | undefined,
  type = 'http',
): boolean {
  const ctx = {
    getType: () => type,
    getHandler: () => handler,
    getClass: () => Routes,
    switchToHttp: () => ({ getRequest: () => ({ auth }) }),
  } as unknown as ExecutionContext;
  return new ClientLockoutGuard(new Reflector()).canActivate(ctx);
}
const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ForbiddenException);
    return ((e as ForbiddenException).getResponse() as { code: string }).code;
  }
  return 'NO_ERROR';
};
const r = new Routes();

describe('ClientLockoutGuard', () => {
  it('a client account reaches portal routes only', () => {
    const client = { organization: { principal: principal('client') } };
    expect(run(r.portal, client)).toBe(true);
    expect(codeOf(() => run(r.internal, client))).toBe(PORTAL_ONLY);
  });

  it('a staff account never uses portal routes, and keeps every internal one', () => {
    const staff = { organization: { principal: principal('internal') } };
    expect(run(r.internal, staff)).toBe(true);
    expect(codeOf(() => run(r.portal, staff))).toBe(STAFF_ONLY);
  });

  it('routes without an organization context (public, identity-only) are untouched', () => {
    expect(run(r.open, undefined)).toBe(true);
    expect(run(r.me, { organization: undefined })).toBe(true);
  });

  it('is HTTP only', () => {
    expect(run(r.internal, { organization: { principal: principal('client') } }, 'ws')).toBe(true);
  });
});
