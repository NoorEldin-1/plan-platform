import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  NotFoundException,
  SetMetadata,
  UseGuards,
  applyDecorators,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { FEATURE_DISABLED_CODE, type FeatureFlagKey } from '@plan/types';
import type { AuthenticatedRequest } from '../../auth/auth.types.js';
import { unauthenticated } from '../../auth/auth.errors.js';
import { FeatureFlagsService } from './feature-flags.service.js';

const FEATURE_KEY = 'plan:tenant-settings:feature';

export const featureDisabled = (key: FeatureFlagKey): NotFoundException =>
  new NotFoundException({
    code: FEATURE_DISABLED_CODE,
    message: 'This feature is not enabled for the organization',
    details: { feature: key },
  });

/** Runs after authentication (global guards first), so an anonymous caller still gets 401, not a feature oracle. */
@Injectable()
export class FeatureGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly flags: FeatureFlagsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const key = this.reflector.getAllAndOverride<FeatureFlagKey | undefined>(FEATURE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!key) return true;
    const organizationId = context.switchToHttp().getRequest<AuthenticatedRequest>().auth
      ?.organization?.organizationId;
    if (!organizationId) throw unauthenticated();
    if (!(await this.flags.isEnabled(organizationId, key))) throw featureDisabled(key);
    return true;
  }
}

/** Route or controller is only reachable when the tenant has the feature on: otherwise 404 `FEATURE_DISABLED`. */
export function RequireFeature(key: FeatureFlagKey): MethodDecorator & ClassDecorator {
  return applyDecorators(
    SetMetadata(FEATURE_KEY, key),
    UseGuards(FeatureGuard),
  ) as MethodDecorator & ClassDecorator;
}

/**
 * For PUBLIC routes that only learn the organization inside the handler (incoming webhooks): records the feature for
 * the coverage test without the guard (which needs an authenticated organization). The handler itself MUST check
 * `FeatureFlagsService.isEnabled(org, key)` and refuse (a public endpoint may answer like an unknown resource).
 */
export function FeatureCheckedInHandler(key: FeatureFlagKey): MethodDecorator & ClassDecorator {
  return SetMetadata(FEATURE_KEY, key) as MethodDecorator & ClassDecorator;
}

/** The feature a handler (or its controller) is gated on, if any. Used by the coverage test. */
export function getRequiredFeature(
  controller: object,
  handler: object,
): FeatureFlagKey | undefined {
  return (Reflect.getMetadata(FEATURE_KEY, handler) ??
    Reflect.getMetadata(FEATURE_KEY, controller)) as FeatureFlagKey | undefined;
}
