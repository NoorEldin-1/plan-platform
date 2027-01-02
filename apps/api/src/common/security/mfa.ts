import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PERMISSION_REQUIREMENTS_KEY } from '@plan/permissions/nest';
import type { AuthenticatedRequest } from '../../auth/auth.types.js';

export const MFA_CONFIG = Symbol.for('plan:mfa-config');
export const REQUIRE_MFA_KEY = 'plan:require-mfa';

/**
 * Marks a route as a privileged operation named `key` (a permission key) whatever its HTTP method: when `key` is in
 * `MFA_PRIVILEGED_PERMISSIONS` and MFA is enforced, the caller's token must prove a second factor. Used for privileged
 * reads (the bulk audit export); state-changing routes are covered by their `@RequirePermission` already.
 */
export const RequireMfa = (key: string): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRE_MFA_KEY, key);

export interface MfaConfig {
  /** `enforce`: privileged operations without MFA are refused with 403 MFA_REQUIRED. `off`: not checked. */
  enforcement: 'off' | 'enforce';
  /** State-changing routes requiring any of these permissions are privileged, and so is any `@RequireMfa(key)` route. */
  privilegedPermissions: ReadonlySet<string>;
  /** Members holding any of these roles need MFA for every state-changing request. */
  privilegedRoles: ReadonlySet<string>;
  /** `amr` values (RFC 8176) that prove a second factor; any one is enough. */
  acceptedAmr: ReadonlySet<string>;
  /** `acr` values that prove MFA (an IdP level-of-assurance mapping, for example Keycloak `acr.loa.map`). */
  acceptedAcr: ReadonlySet<string>;
}

export const DEFAULT_MFA_PRIVILEGED_PERMISSIONS = [
  'org.manage',
  'org.transfer_ownership',
  'admin.settings',
  'integration.manage',
  'role.manage',
  'role.grant',
  'member.suspend',
  'audit.export',
  'settings.manage',
  'ai.manage_policy',
  'automation.replay',
  'project.manage_budget',
  'support_access.manage',
] as const;

const DEFAULT_AMR = ['otp', 'totp', 'hwk', 'mfa', 'webauthn'];

const list = (raw: string | undefined, fallback: readonly string[]): ReadonlySet<string> =>
  new Set(
    raw === undefined
      ? fallback
      : raw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
  );

/**
 * `MFA_ENFORCEMENT` (off | enforce, default off until the production IdP enforces a second factor, readiness item
 * R5), `MFA_PRIVILEGED_PERMISSIONS`, `MFA_PRIVILEGED_ROLES` (default `owner`), `MFA_ACCEPTED_AMR`, `MFA_ACCEPTED_ACR`
 * (comma separated; an empty value means "none").
 */
export function loadMfaConfig(env: Record<string, string | undefined> = process.env): MfaConfig {
  const mode = env.MFA_ENFORCEMENT?.trim().toLowerCase() || 'off';
  if (mode !== 'off' && mode !== 'enforce')
    throw new Error('MFA_ENFORCEMENT must be off or enforce');
  if (mode === 'off' && env.NODE_ENV === 'production') {
    new Logger('Mfa').warn(
      'MFA_ENFORCEMENT is off: privileged operations do not require a second factor',
    );
  }
  return {
    enforcement: mode,
    privilegedPermissions: list(env.MFA_PRIVILEGED_PERMISSIONS, DEFAULT_MFA_PRIVILEGED_PERMISSIONS),
    privilegedRoles: list(env.MFA_PRIVILEGED_ROLES, ['owner']),
    acceptedAmr: list(env.MFA_ACCEPTED_AMR, DEFAULT_AMR),
    acceptedAcr: list(env.MFA_ACCEPTED_ACR, []),
  };
}

/** True when the verified token claims prove a second factor (`amr` or `acr`, per configuration). */
export function hasMfa(claims: Record<string, unknown>, config: MfaConfig): boolean {
  const amr = claims.amr;
  if (Array.isArray(amr) && amr.some((v) => typeof v === 'string' && config.acceptedAmr.has(v))) {
    return true;
  }
  return typeof claims.acr === 'string' && config.acceptedAcr.has(claims.acr);
}

/**
 * The rule for a CHANGE, shared by the HTTP guard and the tools (MCP, assistant): it needs a second factor when any
 * permission it asks for is privileged, or when the caller holds a privileged role.
 */
export function isPrivilegedOperation(
  config: MfaConfig,
  op: { permissions: readonly string[]; roleKeys: readonly string[] },
): boolean {
  return (
    op.permissions.some((p) => config.privilegedPermissions.has(p)) ||
    op.roleKeys.some((r) => config.privilegedRoles.has(r))
  );
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export const mfaRequired = (): ForbiddenException =>
  new ForbiddenException({
    code: 'MFA_REQUIRED',
    message:
      'This operation requires multi-factor authentication. Sign in again with a second factor.',
  });

/**
 * Step-up check for privileged operations. Runs after authentication and the permission check, so only callers
 * allowed to perform the operation learn that a second factor is missing.
 */
@Injectable()
export class MfaGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(MFA_CONFIG) private readonly config: MfaConfig,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    if (this.config.enforcement === 'off' || context.getType() !== 'http') return true;
    const req = context.switchToHttp().getRequest<AuthenticatedRequest & { method?: string }>();
    if (!req.auth) return true; // public route
    if (!this.isPrivileged(context, req)) return true;
    if (hasMfa(req.auth.identity.claims as Record<string, unknown>, this.config)) return true;
    throw mfaRequired();
  }

  private isPrivileged(
    context: ExecutionContext,
    req: AuthenticatedRequest & { method?: string },
  ): boolean {
    const targets = [context.getHandler(), context.getClass()];
    const marked = this.reflector.getAllAndOverride<string | undefined>(REQUIRE_MFA_KEY, targets);
    if (marked !== undefined && this.config.privilegedPermissions.has(marked)) return true;
    // Reads stay open (an administrator can still look); changes are the privileged operations.
    if (SAFE_METHODS.has((req.method ?? 'GET').toUpperCase())) return false;
    const requirements = this.reflector
      .getAll<({ permission: string }[] | undefined)[]>(PERMISSION_REQUIREMENTS_KEY, targets)
      .flat();
    return isPrivilegedOperation(this.config, {
      permissions: requirements.flatMap((r) => (r ? [r.permission] : [])),
      roleKeys: (req.auth?.organization?.roles ?? []).map((r) => r.key),
    });
  }
}
