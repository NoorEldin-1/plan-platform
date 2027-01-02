import type { Tx } from '@plan/database';
import {
  can,
  canLeadProject,
  explainGrantDelegation,
  isActiveOwner,
  toRoleDefinition,
  withProjectLead,
  type Decision,
  type GrantTarget,
  type Principal,
  type ResourceContext,
  type RoleRecord,
} from '@plan/permissions';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { membershipWithGrants, toSnapshot } from '../organizations/owner-protection.js';

// An invitation is only as good as the person behind it: the same rule decides when it is sent and when it is accepted.

export interface InvitedScope {
  type: 'organization' | 'workspace' | 'department' | 'project';
  id: string | null;
}

/**
 * Who may hand out `role` through an invitation: an owner any invitable role, everybody else only Employee and the
 * client role (the same line the members page draws: giving roles to people is for owners). The delegation rule
 * applies on top: `role.grant` at that scope, and every permission of the role.
 */
export function inviteDecision(
  principal: Principal,
  role: RoleRecord,
  scope: InvitedScope,
): Decision {
  const definition = toRoleDefinition(role);
  const everybody = definition.isClientRole === true || (role.isSystem && role.key === 'employee');
  if (!everybody && !isActiveOwner(principal)) {
    return {
      allowed: false,
      reason: 'owner_required',
      message: 'Only an organization owner can invite into this role.',
    };
  }
  const target: GrantTarget = {
    organizationId: principal.organizationId,
    scopeType: scope.type === 'organization' ? 'org' : scope.type,
    scopeId: scope.id ?? principal.organizationId,
  };
  return explainGrantDelegation(principal, definition, target);
}

/**
 * May the person who sent the invitation still send it, as their access is NOW? Returns the reason when not.
 * `null` as the inviter means nobody answers for the invitation any more.
 */
export async function inviterRefusal(
  tx: Tx,
  organizationId: string,
  inviterMembershipId: string | null,
  role: RoleRecord,
  scope: InvitedScope,
  resource: ResourceContext,
): Promise<string | null> {
  if (!inviterMembershipId) return 'inviter_missing';
  const row = await tx.membership.findFirst({
    where: { id: inviterMembershipId, organizationId, removedAt: null },
    include: membershipWithGrants,
  });
  if (!row || row.status !== 'active') return 'inviter_not_active';
  const inviter = toSnapshot(row);

  // Client access to one project is shared by the people who lead it, whatever their role elsewhere.
  if (role.isSystem && role.key === 'client' && scope.type === 'project' && scope.id) {
    const project = await tx.project.findFirst({ where: { id: scope.id, organizationId } });
    if (!project || project.deletedAt) return 'scope_gone';
    const leads =
      project.ownerMembershipId === row.id ||
      (await tx.projectMember.count({
        where: { organizationId, projectId: project.id, membershipId: row.id, role: 'manager' },
      })) > 0;
    const principal = leads ? withProjectLead(inviter, [project.id]) : inviter;
    return canLeadProject(principal, 'client.manage_access', project)
      ? null
      : 'no_manage_access_on_project';
  }

  if (!can(inviter, 'member.invite', resource)) return 'no_member_invite_in_scope';
  const decision = inviteDecision(inviter, role, scope);
  return decision.allowed ? null : decision.reason;
}

/**
 * Ends every open invitation a member sent: they lost their access, and the invitation lost its authority with it.
 * Runs in the transaction of the suspension or removal. Returns how many were ended.
 */
export async function revokeInvitationsOf(
  tx: Tx,
  actor: Actor,
  membershipId: string,
  reason: 'inviter_removed' | 'inviter_suspended',
): Promise<number> {
  const open = { acceptedAt: null, revokedAt: null };
  const rows = await tx.invitation.findMany({
    where: {
      organizationId: actor.organizationId,
      invitedByMembershipId: membershipId,
      ...open,
    },
    select: { id: true, email: true, role: { select: { key: true } } },
  });
  let ended = 0;
  for (const row of rows) {
    // The condition again: somebody may have accepted it in between.
    const { count } = await tx.invitation.updateMany({
      where: { id: row.id, organizationId: actor.organizationId, ...open },
      data: { revokedAt: new Date() },
    });
    if (count === 0) continue;
    ended += 1;
    await recordChange(tx, actor, {
      operation: 'member.invite.revoke',
      resourceType: 'invitation',
      resourceId: row.id,
      summary: { email: row.email, roleKey: row.role.key, reason },
      eventType: 'invitation.revoked',
      payload: { invitationId: row.id },
    });
  }
  return ended;
}
