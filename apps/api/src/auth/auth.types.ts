import type { Principal } from '@plan/permissions';
import type { VerifiedIdentity } from '@plan/auth';
import type { CorrelatedRequest } from '../common/correlation.js';

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  locale: string;
}

export interface RoleSummary {
  key: string;
  name: string;
}

/** Everything the API knows about the acting membership of an org-scoped request. */
export interface ActiveOrganization {
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  membershipId: string;
  roles: RoleSummary[];
  principal: Principal;
  /** Set when a platform operator acts through a support-access grant instead of a membership (task 4.8a). */
  supportGrant?: { id: string; expiresAt: string; scope: string[] };
}

/** Attached to the request by `AuthGuard`. */
export interface AuthContext {
  identity: VerifiedIdentity;
  user: AuthUser;
  /** Present on org-scoped routes after the membership check passed. */
  organization?: ActiveOrganization;
}

export interface AuthenticatedRequest extends CorrelatedRequest {
  auth?: AuthContext;
}
