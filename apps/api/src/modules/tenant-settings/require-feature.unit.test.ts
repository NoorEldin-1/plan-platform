import 'reflect-metadata';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { BUILTIN_FEATURE_FLAG_DEFAULTS, type FeatureFlagKey } from '@plan/types';
import { describe, expect, it, vi } from 'vitest';
import { FeatureGuard, RequireFeature } from './require-feature.js';
import type { FeatureFlagsService } from './feature-flags.service.js';

class Gated {
  @RequireFeature('ai.external_providers')
  gated(): void {}
  open(): void {}
}

function ctx(handler: () => void, organizationId: string | undefined): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => Gated,
    switchToHttp: () => ({
      getRequest: () => ({
        auth: organizationId ? { organization: { organizationId } } : undefined,
      }),
    }),
  } as unknown as ExecutionContext;
}

function guardWith(enabled: Partial<Record<FeatureFlagKey, boolean>>) {
  const isEnabled = vi.fn(
    async (_org: string, key: FeatureFlagKey) => enabled[key] ?? BUILTIN_FEATURE_FLAG_DEFAULTS[key],
  );
  const guard = new FeatureGuard(new Reflector(), { isEnabled } as unknown as FeatureFlagsService);
  return { guard, isEnabled };
}

describe('FeatureGuard', () => {
  const proto = Gated.prototype;

  it('lets a route without a feature through without asking the service', async () => {
    const { guard, isEnabled } = guardWith({});
    await expect(guard.canActivate(ctx(proto.open, 'o'))).resolves.toBe(true);
    expect(isEnabled).not.toHaveBeenCalled();
  });

  it('answers 404 FEATURE_DISABLED when the flag is off for the tenant', async () => {
    const { guard } = guardWith({});
    await expect(guard.canActivate(ctx(proto.gated, 'org-1'))).rejects.toMatchObject({
      status: 404,
      response: { code: 'FEATURE_DISABLED', details: { feature: 'ai.external_providers' } },
    });
  });

  it('lets the request through when the flag is on, asking for the caller organization', async () => {
    const { guard, isEnabled } = guardWith({ 'ai.external_providers': true });
    await expect(guard.canActivate(ctx(proto.gated, 'org-9'))).resolves.toBe(true);
    expect(isEnabled).toHaveBeenCalledWith('org-9', 'ai.external_providers');
  });

  it('refuses a request without an organization context as unauthenticated', async () => {
    const { guard } = guardWith({ 'ai.external_providers': true });
    await expect(guard.canActivate(ctx(proto.gated, undefined))).rejects.toMatchObject({
      status: 401,
    });
  });
});
