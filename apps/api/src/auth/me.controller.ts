import { Controller, Get, Headers } from '@nestjs/common';
import {
  effectivePermissions,
  isGrantExpired,
  orgResource,
  type Principal,
} from '@plan/permissions';
import { SkipPermissionCheck } from '@plan/permissions/nest';
import { assertUuid } from '@plan/database';
import { HttpException } from '@nestjs/common';
import { AUTH_ERROR } from './auth.errors.js';
import type { AuthContext } from './auth.types.js';
import { CurrentAuth, IdentityOnly } from './decorators.js';
import { MembershipService, type MembershipSummary } from './membership.service.js';

export interface MeResponse {
  user: { id: string; email: string; displayName: string; locale: string };
  identity: { issuer: string; subject: string };
  /** Every membership (any status) for the organization switcher. */
  memberships: MembershipSummary[];
  /**
   * Context of the organization named by `X-Org-Id`, when the caller is an active member.
   * `null` when the header is absent or access is not possible (see `activeOrganizationError`).
   */
  activeOrganization: {
    organizationId: string;
    membershipId: string;
    membershipType: 'internal' | 'client';
    roles: { key: string; name: string }[];
    /** Effective organization-level permissions, from the permissions engine. */
    permissions: string[];
    /**
     * Permissions the caller holds ONLY at a narrower scope (department, workspace, project, resource), for the UI's
     * coarse gating (which pages to offer). They grant nothing by themselves: every request is still authorized
     * at the exact scope of the thing it touches.
     */
    scopedPermissions: string[];
  } | null;
  /** Why `activeOrganization` is null although the header was sent. */
  activeOrganizationError: string | null;
}

/** Permissions held in some live grant at a narrower-than-organization scope, minus the organization-level ones. */
function scopedOnly(principal: Principal, orgLevel: readonly string[]): string[] {
  if (principal.status !== 'active' || principal.membershipType !== 'internal') return [];
  const now = Date.now();
  const have = new Set(orgLevel);
  const out = new Set<string>();
  for (const g of principal.grants) {
    if (g.scopeType === 'org' || isGrantExpired(g, now)) continue;
    for (const p of g.role.permissions) if (!have.has(p)) out.add(p);
  }
  return [...out].sort();
}

/** `X-Org-Id` is advisory here: /me reports, it never fails because of the header. */
@Controller('me')
@IdentityOnly()
@SkipPermissionCheck()
export class MeController {
  constructor(private readonly memberships: MembershipService) {}

  @Get()
  async me(
    @CurrentAuth() auth: AuthContext,
    @Headers('x-org-id') orgHeader?: string | string[],
  ): Promise<MeResponse> {
    const memberships = await this.memberships.listMemberships(auth.user.id);
    const { activeOrganization, activeOrganizationError } = await this.activeOrganization(
      auth,
      orgHeader,
    );
    return {
      user: auth.user,
      identity: { issuer: auth.identity.issuer, subject: auth.identity.subject },
      memberships,
      activeOrganization,
      activeOrganizationError,
    };
  }

  @Get('organizations')
  async organizations(
    @CurrentAuth() auth: AuthContext,
  ): Promise<{ organizations: MembershipSummary[] }> {
    return { organizations: await this.memberships.listMemberships(auth.user.id) };
  }

  private async activeOrganization(
    auth: AuthContext,
    header: string | string[] | undefined,
  ): Promise<Pick<MeResponse, 'activeOrganization' | 'activeOrganizationError'>> {
    const none = (
      error: string | null,
    ): Pick<MeResponse, 'activeOrganization' | 'activeOrganizationError'> => ({
      activeOrganization: null,
      activeOrganizationError: error,
    });
    if (header === undefined || (typeof header === 'string' && header.trim() === ''))
      return none(null);
    if (Array.isArray(header)) return none(AUTH_ERROR.ORG_INVALID);
    let orgId: string;
    try {
      orgId = assertUuid(header.trim(), 'X-Org-Id');
    } catch {
      return none(AUTH_ERROR.ORG_INVALID);
    }
    try {
      const active = await this.memberships.loadActiveOrganization(auth.user.id, orgId);
      const orgLevel = effectivePermissions(active.principal, orgResource(active.organizationId));
      return {
        activeOrganization: {
          organizationId: active.organizationId,
          membershipId: active.membershipId,
          membershipType: active.principal.membershipType === 'client' ? 'client' : 'internal',
          roles: active.roles,
          permissions: orgLevel,
          scopedPermissions: scopedOnly(active.principal, orgLevel),
        },
        activeOrganizationError: null,
      };
    } catch (error) {
      if (error instanceof HttpException) {
        const body = error.getResponse() as { code?: string };
        return none(body.code ?? AUTH_ERROR.NOT_A_MEMBER);
      }
      throw error;
    }
  }
}
