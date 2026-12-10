import { explain, isGrantExpired } from './evaluate.js';
import { isNonEmptyString } from './scope.js';
import type {
  Decision,
  EvaluateOptions,
  Grant,
  MembershipStatus,
  MembershipType,
  Principal,
} from './types.js';

/** A membership in an organization, as needed for owner bookkeeping. */
export interface MembershipSnapshot extends Principal {
  readonly membershipId: string;
}

export interface MembershipPatch {
  readonly status?: MembershipStatus;
  readonly membershipType?: MembershipType;
  readonly grants?: readonly Grant[];
}

const OWNER_PERMISSION = 'org.transfer_ownership' as const;

/**
 * An active owner is an active, internal membership holding an unexpired org-scope
 * grant whose role carries `org.transfer_ownership` unconditionally.
 */
export function isActiveOwner(
  member: Pick<Principal, 'organizationId' | 'status' | 'membershipType' | 'grants'>,
  options: EvaluateOptions = {},
): boolean {
  if (member.status !== 'active' || member.membershipType !== 'internal') return false;
  const now = options.now ?? Date.now();
  return (member.grants ?? []).some(
    (g) =>
      g?.scopeType === 'org' &&
      g.scopeId === member.organizationId &&
      Array.isArray(g.role?.permissions) &&
      g.role.permissions.includes(OWNER_PERMISSION) &&
      !isGrantExpired(g, now),
  );
}

export function countActiveOwners(
  organizationId: string,
  members: readonly MembershipSnapshot[],
  options?: EvaluateOptions,
): number {
  return members.filter((m) => m.organizationId === organizationId && isActiveOwner(m, options))
    .length;
}

/**
 * Last-owner protection. Simulates `patch` on membership `membershipId` and
 * denies it when it would take the organization from having an active owner to
 * having none. Express removal as `{ status: 'removed' }`, demotion as a reduced
 * `grants` list.
 */
export function checkOwnerProtection(
  organizationId: string,
  members: readonly MembershipSnapshot[],
  membershipId: string,
  patch: MembershipPatch,
  options?: EvaluateOptions,
): Decision {
  const inOrg = members.filter((m) => m.organizationId === organizationId);
  const target = inOrg.find((m) => m.membershipId === membershipId);
  if (!target) {
    return {
      allowed: false,
      reason: 'unknown_membership',
      message: 'The membership is not part of this organization.',
    };
  }
  const before = countActiveOwners(organizationId, inOrg, options);
  const after = countActiveOwners(
    organizationId,
    inOrg.map((m) => (m === target ? { ...m, ...definedOnly(patch) } : m)),
    options,
  );
  if (before > 0 && after === 0) {
    return {
      allowed: false,
      reason: 'last_owner',
      message: 'The last active owner cannot be removed, suspended or demoted.',
    };
  }
  return { allowed: true, reason: 'granted', message: 'The organization keeps an active owner.' };
}

export function wouldRemoveLastOwner(
  organizationId: string,
  members: readonly MembershipSnapshot[],
  membershipId: string,
  patch: MembershipPatch,
  options?: EvaluateOptions,
): boolean {
  return !checkOwnerProtection(organizationId, members, membershipId, patch, options).allowed;
}

function definedOnly(patch: MembershipPatch): MembershipPatch {
  return Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as MembershipPatch;
}

/**
 * Ownership transfer needs an active owner actor (org.transfer_ownership) and an
 * active, internal successor in the same organization who is a different person.
 */
export function explainOwnershipTransfer(
  actor: Principal,
  successor: Principal,
  options: EvaluateOptions = {},
): Decision {
  const gate = explain(
    actor,
    OWNER_PERMISSION,
    { organizationId: actor?.organizationId, scopes: [] },
    options,
  );
  if (!gate.allowed) return gate;
  if (
    typeof successor !== 'object' ||
    successor === null ||
    !isNonEmptyString(successor.userId) ||
    successor.organizationId !== actor.organizationId ||
    successor.status !== 'active' ||
    successor.membershipType !== 'internal'
  ) {
    return {
      allowed: false,
      reason: 'successor_invalid',
      message: 'The successor must be an active internal member of the same organization.',
    };
  }
  if (successor.userId === actor.userId) {
    return {
      allowed: false,
      reason: 'successor_invalid',
      message: 'The successor must be a different person.',
    };
  }
  return { allowed: true, reason: 'granted', message: 'Ownership can be transferred.' };
}
