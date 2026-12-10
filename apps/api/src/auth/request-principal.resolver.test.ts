import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { RequestPrincipalResolver } from './request-principal.resolver.js';

const ctx = (req: unknown) =>
  ({ switchToHttp: () => ({ getRequest: () => req }) }) as unknown as ExecutionContext;

describe('RequestPrincipalResolver', () => {
  const resolver = new RequestPrincipalResolver();

  it('returns the principal the AuthGuard validated', () => {
    const principal = { userId: 'u', organizationId: 'o' };
    expect(resolver.resolve(ctx({ auth: { organization: { principal } } }))).toBe(principal);
  });

  it('has no principal for identity-only or unauthenticated requests', () => {
    expect(resolver.resolve(ctx({}))).toBeUndefined();
    expect(resolver.resolve(ctx({ auth: { user: {} } }))).toBeUndefined();
  });
});
