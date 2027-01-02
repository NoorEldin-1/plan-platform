import { randomUUID } from 'node:crypto';
import { ForbiddenException, HttpException, Inject, Injectable } from '@nestjs/common';
import {
  setTenantContext,
  withInviteToken,
  withTenant,
  type Prisma,
  type PrismaClient,
  type ScopeType,
  type Tx,
} from '@plan/database';
import {
  INVITATION_EVENT_TYPES,
  sealValue,
  type InvitationEmailPayload,
} from '@plan/notifications';
import {
  can,
  isGrantExpired,
  orgResource,
  type Principal,
  type ResourceContext,
} from '@plan/permissions';
import { DB } from '../../database/database.module.js';
import {
  computeExpiry,
  generateInviteToken,
  hashInviteToken,
  invitationStatus,
  isExpired,
  isPlausibleToken,
  maskEmail,
  normalizeEmail,
  type InvitationStatus,
} from './invitation-token.js';
import {
  INVITATIONS_CLOCK,
  INVITATIONS_CONFIG,
  type Clock,
  type InvitationsConfig,
} from './invitations.config.js';
import {
  alreadyMember,
  delegationDenied,
  emailMismatch,
  emailNotVerified,
  INVITE_ERROR,
  invitationExpired,
  invitationNotFound,
  invitationRevoked,
  invitationUsed,
  notPending,
  organizationUnavailable,
  pendingExists,
  resourceNotFound,
  guestInvitesDisabled,
  roleNotInvitable,
} from './invitations.errors.js';
import type { CreateInvitationInput, ListInvitationsInput } from './invitations.schemas.js';
import { inviteDecision, inviterRefusal } from './inviter-authority.js';

/** The acting membership of an org-scoped request. */
export interface InviterActor {
  userId: string;
  displayName: string;
  organizationId: string;
  membershipId: string;
  principal: Principal;
  correlationId?: string;
}

/** The authenticated person accepting an invitation (no organization context yet). */
export interface Invitee {
  userId: string;
  /** Verified e-mail claim of the access token. */
  email: string | undefined;
  emailVerified: boolean;
  correlationId?: string;
}

/**
 * DB `scope_type`. The API only accepts organization, workspace and department today; project and
 * resource scopes arrive with their Phase 2 tables (until then no such invitation can be created).
 */
export type InviteScopeType = ScopeType;

export interface InviteScope {
  type: InviteScopeType;
  /** null for the whole organization. */
  id: string | null;
}

export interface InvitationDto {
  id: string;
  email: string;
  role: { id: string; key: string; name: string };
  scope: { type: InviteScopeType; id: string | null; name: string | null };
  status: InvitationStatus;
  invitedBy: { membershipId: string; name: string } | null;
  createdAt: string;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
}

/** Returned once, to the inviter, when a link is (re)issued. */
export interface IssuedInvitationDto extends InvitationDto {
  inviteLink: string;
}

export interface InvitationPreviewDto {
  status: InvitationStatus;
  organization: { name: string };
  invitedBy: { name: string } | null;
  role: { key: string; name: string };
  scope: { type: InviteScopeType; name: string | null };
  /** Masked: enough for the recipient to recognise it. */
  email: string;
  expiresAt: string;
}

export interface AcceptedInvitationDto {
  organizationId: string;
  organizationName: string;
  membershipId: string;
  role: { key: string; name: string };
  scope: { type: InviteScopeType; id: string | null };
}

interface LockedInvitation {
  id: string;
  email: string;
  roleId: string;
  tokenHash: string;
  scopeType: InviteScopeType;
  scopeId: string | null;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  invitedByMembershipId: string | null;
}

type InvitationRow = Prisma.InvitationGetPayload<{
  include: { role: true; invitedBy: { include: { user: true } } };
}>;

const INVITE_INCLUDE = { role: true, invitedBy: { include: { user: true } } } as const;

const isUniqueViolation = (e: unknown): boolean =>
  (e as { code?: unknown } | null)?.code === 'P2002' ||
  (typeof (e as { message?: unknown } | null)?.message === 'string' &&
    (e as { message: string }).message.includes('Unique constraint'));

const forbidden = (): ForbiddenException =>
  new ForbiddenException({ code: 'FORBIDDEN', message: 'Access denied' });

/** DB scope -> the resource the permissions engine reasons about. */
function scopeResource(orgId: string, scope: InviteScope): ResourceContext {
  return scope.type === 'organization' || !scope.id
    ? orgResource(orgId)
    : { organizationId: orgId, scopes: [{ type: scope.type, id: scope.id }] };
}

@Injectable()
export class InvitationsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(INVITATIONS_CONFIG) private readonly config: InvitationsConfig,
    @Inject(INVITATIONS_CLOCK) private readonly clock: Clock,
  ) {}

  // ---------------------------------------------------------------------------------------------
  // Inviter side (organization scoped)
  // ---------------------------------------------------------------------------------------------

  /**
   * The cheap gate of the inviter routes, run BEFORE the request body is validated: another organization's id is
   * 404 and a member who may invite nowhere is 403, whatever they sent (no validation answer to strangers).
   */
  assertMayInvite(actor: InviterActor, orgId: string): void {
    this.assertOwnOrganization(actor, orgId);
    this.visibleScopes(actor.principal);
  }

  /** The organization's invitation policy: readable by anyone who may invite somewhere. */
  async policy(actor: InviterActor, orgId: string): Promise<{ allowGuestInvites: boolean }> {
    this.assertOwnOrganization(actor, orgId);
    this.visibleScopes(actor.principal); // 403 unless member.invite is held somewhere
    return withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const settings = await tx.tenantSettings.findUnique({
          where: { organizationId: actor.organizationId },
          select: { allowGuestInvites: true },
        });
        return { allowGuestInvites: settings?.allowGuestInvites ?? true };
      },
      { db: this.db },
    );
  }

  async create(
    actor: InviterActor,
    orgId: string,
    input: CreateInvitationInput,
  ): Promise<IssuedInvitationDto> {
    this.assertOwnOrganization(actor, orgId);
    const scope: InviteScope = input.scope
      ? { type: input.scope.type, id: input.scope.id ?? null }
      : { type: 'organization', id: null };
    this.visibleScopes(actor.principal); // 403 unless member.invite is held somewhere
    const role = await this.loadRole(actor, input.roleId);
    await this.authorize(actor, role, scope, null);
    return this.issue(actor, role, scope, input);
  }

  /**
   * Invites a client to one project (from the project's Client access page). The caller has already checked
   * `client.manage_access` on that project; accepting grants the client role on the project and portal access.
   */
  async createClientInvitation(
    actor: InviterActor,
    projectId: string,
    input: { email: string; expiresInDays?: number | undefined; locale?: 'en' | 'ar' | undefined },
  ): Promise<IssuedInvitationDto> {
    const client = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) =>
        tx.role.findFirst({
          where: { organizationId: actor.organizationId, key: 'client', isSystem: true },
          select: { id: true },
        }),
      { db: this.db },
    );
    if (!client) throw resourceNotFound('role');
    const role = await this.loadRole(actor, client.id);
    return this.issue(
      actor,
      role,
      { type: 'project', id: projectId },
      { ...input, email: normalizeEmail(input.email) },
    );
  }

  private async issue(
    actor: InviterActor,
    role: Awaited<ReturnType<InvitationsService['loadRole']>>,
    scope: InviteScope,
    input: { email: string; expiresInDays?: number | undefined; locale?: 'en' | 'ar' | undefined },
  ): Promise<IssuedInvitationDto> {
    const guest = this.isGuestRole(role);

    const now = this.clock();
    const ttl = input.expiresInDays ?? this.config.ttlDays;
    const { token, tokenHash } = generateInviteToken();
    const id = randomUUID();

    const row = await withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        await this.assertScopeExists(tx, actor.organizationId, scope);
        if (guest) await this.assertGuestInvitesAllowed(tx, actor.organizationId);
        // Serializes concurrent invitations for the same address in this organization.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${actor.organizationId}), hashtext(${input.email}))`;

        if (await this.isMember(tx, actor.organizationId, input.email)) throw alreadyMember();
        const pending = await tx.invitation.findFirst({
          where: {
            organizationId: actor.organizationId,
            email: input.email,
            acceptedAt: null,
            revokedAt: null,
            expiresAt: { gt: now },
          },
          select: { id: true },
        });
        if (pending) throw pendingExists(pending.id);

        const org = await tx.organization.findUniqueOrThrow({
          where: { id: actor.organizationId },
        });
        const expiresAt = computeExpiry(now, ttl);
        const created = await tx.invitation.create({
          data: {
            id,
            organizationId: actor.organizationId,
            email: input.email,
            roleId: role.id,
            scopeType: scope.type,
            scopeId: scope.id,
            tokenHash,
            invitedByMembershipId: actor.membershipId,
            createdAt: now,
            expiresAt,
          },
          include: INVITE_INCLUDE,
        });

        const payload: InvitationEmailPayload = {
          invitationId: id,
          email: input.email,
          locale: input.locale ?? (org.defaultLocale === 'ar' ? 'ar' : 'en'),
          organizationName: org.name,
          inviterName: actor.displayName,
          roleName: role.name,
          expiresAt: expiresAt.toISOString(),
          sealedToken: sealValue(this.config.sealKey, token, id),
        };
        await this.record(tx, actor.organizationId, actor.userId, actor.correlationId, {
          operation: 'member.invite',
          resourceId: id,
          summary: {
            email: input.email,
            roleId: role.id,
            roleKey: role.key,
            scopeType: scope.type,
            scopeId: scope.id,
            expiresAt: expiresAt.toISOString(),
          },
          eventType: INVITATION_EVENT_TYPES.created,
          payload: payload as unknown as Prisma.InputJsonValue,
        });
        return { created, names: await this.scopeNames(tx, actor.organizationId, [created]) };
      },
      { db: this.db },
    );
    return { ...this.toDto(row.created, now, row.names), inviteLink: this.linkFor(token) };
  }

  async list(
    actor: InviterActor,
    orgId: string,
    query: ListInvitationsInput,
  ): Promise<{ items: InvitationDto[]; total: number }> {
    this.assertOwnOrganization(actor, orgId);
    const visible = this.visibleScopes(actor.principal);
    const now = this.clock();
    const open = { acceptedAt: null, revokedAt: null };
    const byStatus: Prisma.InvitationWhereInput =
      query.status === 'pending'
        ? { ...open, expiresAt: { gt: now } }
        : query.status === 'expired'
          ? { ...open, expiresAt: { lte: now } }
          : query.status === 'accepted'
            ? { acceptedAt: { not: null } }
            : query.status === 'revoked'
              ? { revokedAt: { not: null } }
              : {};
    const byScope: Prisma.InvitationWhereInput =
      visible === 'all'
        ? {}
        : {
            OR: [
              { scopeType: 'department', scopeId: { in: visible.departmentIds } },
              { scopeType: 'workspace', scopeId: { in: visible.workspaceIds } },
            ],
          };
    const where: Prisma.InvitationWhereInput = {
      AND: [{ organizationId: actor.organizationId }, byStatus, byScope],
    };
    return withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const [rows, total] = await Promise.all([
          tx.invitation.findMany({
            where,
            include: INVITE_INCLUDE,
            orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
            take: query.limit,
            skip: query.offset,
          }),
          tx.invitation.count({ where }),
        ]);
        const names = await this.scopeNames(tx, actor.organizationId, rows);
        return { items: rows.map((r) => this.toDto(r, now, names)), total };
      },
      { db: this.db },
    );
  }

  async revoke(actor: InviterActor, orgId: string, invitationId: string): Promise<InvitationDto> {
    this.assertOwnOrganization(actor, orgId);
    const now = this.clock();
    const result = await this.mutateInvitation(actor, invitationId, async (tx, locked, role) => {
      const status = invitationStatus(locked, now);
      if (status === 'accepted') throw notPending(status);
      if (status !== 'revoked') {
        await tx.invitation.update({ where: { id: locked.id }, data: { revokedAt: now } });
        await this.record(tx, actor.organizationId, actor.userId, actor.correlationId, {
          operation: 'member.invite.revoke',
          resourceId: locked.id,
          summary: { email: locked.email, roleKey: role.key, previousStatus: status },
          eventType: 'invitation.revoked',
          payload: { invitationId: locked.id },
        });
      }
    });
    return this.toDto(result.row, now, result.names);
  }

  /**
   * Issues a NEW single-use link (the previous one stops working) and extends the lifetime. Works for
   * pending and expired invitations; accepted and revoked ones are final.
   */
  async resend(
    actor: InviterActor,
    orgId: string,
    invitationId: string,
  ): Promise<IssuedInvitationDto> {
    this.assertOwnOrganization(actor, orgId);
    const now = this.clock();
    const { token, tokenHash } = generateInviteToken();
    const result = await this.mutateInvitation(actor, invitationId, async (tx, locked, role) => {
      const status = invitationStatus(locked, now);
      if (status === 'accepted' || status === 'revoked') throw notPending(status);
      if (role.guest) await this.assertGuestInvitesAllowed(tx, actor.organizationId);
      if (await this.isMember(tx, actor.organizationId, locked.email)) throw alreadyMember();

      const org = await tx.organization.findUniqueOrThrow({ where: { id: actor.organizationId } });
      const expiresAt = computeExpiry(now, this.config.ttlDays);
      // Whoever resends it answers for it from now on (they were just checked for this role and scope).
      await tx.invitation.update({
        where: { id: locked.id },
        data: { tokenHash, expiresAt, invitedByMembershipId: actor.membershipId },
      });
      const payload: InvitationEmailPayload = {
        invitationId: locked.id,
        email: locked.email,
        locale: org.defaultLocale === 'ar' ? 'ar' : 'en',
        organizationName: org.name,
        inviterName: actor.displayName,
        roleName: role.name,
        expiresAt: expiresAt.toISOString(),
        sealedToken: sealValue(this.config.sealKey, token, locked.id),
      };
      await this.record(tx, actor.organizationId, actor.userId, actor.correlationId, {
        operation: 'member.invite.resend',
        resourceId: locked.id,
        summary: {
          email: locked.email,
          roleKey: role.key,
          previousStatus: status,
          expiresAt: expiresAt.toISOString(),
        },
        eventType: INVITATION_EVENT_TYPES.resent,
        payload: payload as unknown as Prisma.InputJsonValue,
      });
    });
    return { ...this.toDto(result.row, now, result.names), inviteLink: this.linkFor(token) };
  }

  // ---------------------------------------------------------------------------------------------
  // Token holder side (public preview, authenticated accept)
  // ---------------------------------------------------------------------------------------------

  /**
   * Public preview. Only what the recipient needs to decide: organization name, inviter name, role,
   * scope, a masked e-mail, status and expiry. Unknown, malformed and unusable-organization links all
   * give the same 404.
   */
  async preview(token: string): Promise<InvitationPreviewDto> {
    if (!isPlausibleToken(token)) throw invitationNotFound();
    const hash = hashInviteToken(token);
    const now = this.clock();
    const result = await withInviteToken(
      hash,
      async (tx) => {
        const inv = await tx.invitation.findUnique({ where: { tokenHash: hash } });
        if (!inv) return null;
        // The organization id comes from the row the token hash matched: widen the context to it.
        await setTenantContext(tx, { orgId: inv.organizationId, inviteTokenHash: hash });
        const [org, role, inviter, names] = await Promise.all([
          tx.organization.findUnique({ where: { id: inv.organizationId } }),
          tx.role.findUnique({ where: { id: inv.roleId } }),
          inv.invitedByMembershipId
            ? tx.membership.findFirst({
                where: { id: inv.invitedByMembershipId, organizationId: inv.organizationId },
                include: { user: true },
              })
            : Promise.resolve(null),
          this.scopeNames(tx, inv.organizationId, [inv]),
        ]);
        return { inv, org, role, inviter, names };
      },
      { db: this.db },
    );
    if (!result?.org || !result.role || result.org.status !== 'active') throw invitationNotFound();
    const { inv, org, role, inviter, names } = result;
    return {
      status: invitationStatus(inv, now),
      organization: { name: org.name },
      invitedBy: inviter ? { name: inviter.user.displayName } : null,
      role: { key: role.key, name: role.name },
      scope: { type: inv.scopeType, name: inv.scopeId ? (names.get(inv.scopeId) ?? null) : null },
      email: maskEmail(inv.email),
      expiresAt: inv.expiresAt.toISOString(),
    };
  }

  /**
   * Accepts an invitation as the signed-in user. The invitation row is locked (`FOR UPDATE`) inside
   * one transaction that also creates the membership and the role grant and writes the audit and
   * outbox rows, so two parallel accepts can never both succeed.
   */
  async accept(invitee: Invitee, token: string): Promise<AcceptedInvitationDto> {
    if (!isPlausibleToken(token)) throw invitationNotFound();
    const hash = hashInviteToken(token);

    // Step 1: find which organization the token belongs to (read-only, matches this hash only).
    const found = await withInviteToken(
      hash,
      (tx) =>
        tx.invitation.findUnique({
          where: { tokenHash: hash },
          select: { id: true, organizationId: true },
        }),
      { db: this.db },
    );
    if (!found) throw invitationNotFound();
    const orgId = found.organizationId;

    const denial: { reason?: string } = {};
    try {
      return await withTenant(
        orgId,
        invitee.userId,
        (tx) => this.acceptLocked(tx, invitee, orgId, found.id, hash, denial),
        {
          db: this.db,
        },
      );
    } catch (error) {
      if (denial.reason) {
        await this.auditDenied(orgId, invitee, found.id, denial.reason);
      } else if (error instanceof HttpException) {
        const code = (error.getResponse() as { code?: string }).code;
        if (code === INVITE_ERROR.EMAIL_MISMATCH || code === INVITE_ERROR.EMAIL_NOT_VERIFIED) {
          await this.auditDenied(orgId, invitee, found.id, code);
        }
      }
      throw error;
    }
  }

  private async acceptLocked(
    tx: Tx,
    invitee: Invitee,
    orgId: string,
    invitationId: string,
    hash: string,
    /** Set when the inviter's authority is gone, for the audit row written after the rollback. */
    denial: { reason?: string },
  ): Promise<AcceptedInvitationDto> {
    const now = this.clock();
    const locked = await this.lock(tx, orgId, invitationId);
    // A resend between the lookup and the lock rotated the token: the presented one is dead.
    if (!locked || locked.tokenHash !== hash) throw invitationNotFound();

    if (locked.revokedAt) throw invitationRevoked();
    if (locked.acceptedAt) throw invitationUsed();
    if (isExpired(locked.expiresAt, now)) throw invitationExpired();

    if (!invitee.emailVerified || !invitee.email) throw emailNotVerified();
    if (normalizeEmail(invitee.email) !== locked.email) throw emailMismatch();

    const org = await tx.organization.findUnique({ where: { id: orgId } });
    if (!org || org.status !== 'active') throw organizationUnavailable();

    const role = await tx.role.findUniqueOrThrow({
      where: { id: locked.roleId },
      include: { permissions: { include: { permission: true } } },
    });
    // Whoever issued the invitation lost the right to: the invitation lost its authority with it.
    const scope: InviteScope = { type: locked.scopeType, id: locked.scopeId };
    const refusal = await inviterRefusal(
      tx,
      orgId,
      locked.invitedByMembershipId,
      role,
      scope,
      scopeResource(orgId, scope),
    );
    if (refusal) {
      denial.reason = refusal;
      throw invitationRevoked();
    }
    // The workspace/department the role was offered in no longer exists: nothing left to grant.
    if (!(await this.scopeExists(tx, orgId, { type: locked.scopeType, id: locked.scopeId }))) {
      throw invitationRevoked();
    }

    const existing = await tx.membership.findFirst({
      where: { organizationId: orgId, userId: invitee.userId },
      select: { id: true, removedAt: true },
    });
    // Also covers suspended members: an invitation never reactivates. Somebody who was removed may be invited again.
    if (existing && !existing.removedAt) throw alreadyMember();

    let membership;
    try {
      // A department-scoped invitation also places the person in that department, so they show up
      // under it (filters, counts, their manager's lists) instead of having no department at all.
      const departmentId = locked.scopeType === 'department' ? locked.scopeId : null;
      membership = existing
        ? await tx.membership.update({
            where: { id: existing.id },
            data: { status: 'active', removedAt: null, departmentId },
          })
        : await tx.membership.create({
            data: { organizationId: orgId, userId: invitee.userId, status: 'active', departmentId },
          });
    } catch (error) {
      if (isUniqueViolation(error)) throw alreadyMember();
      throw error;
    }
    // Coming back is a new start: the channels they were in before are joined, or offered to them, again.
    if (existing) {
      const mine = await tx.chatChannel.findMany({
        where: { organizationId: orgId, kind: 'channel' },
        select: { id: true },
      });
      await tx.chatChannelMember.updateMany({
        where: {
          organizationId: orgId,
          userId: invitee.userId,
          joined: true,
          channelId: { in: mine.map((c) => c.id) },
        },
        data: { joined: false },
      });
    }
    const grant = await tx.membershipRoleGrant.create({
      data: {
        organizationId: orgId,
        membershipId: membership.id,
        roleId: role.id,
        scopeType: locked.scopeType,
        scopeId: locked.scopeId,
        grantedByMembershipId: locked.invitedByMembershipId,
      },
    });
    if (role.key === 'client' && locked.scopeType === 'project' && locked.scopeId) {
      // Same shape as granting portal access from the Client access page: an organization-scope client marker
      // (keeps the account a client principal) plus the project's portal access.
      await tx.membershipRoleGrant.create({
        data: {
          organizationId: orgId,
          membershipId: membership.id,
          roleId: role.id,
          scopeType: 'organization',
          grantedByMembershipId: locked.invitedByMembershipId,
        },
      });
      await tx.clientAccessGrant.create({
        data: {
          organizationId: orgId,
          projectId: locked.scopeId,
          membershipId: membership.id,
          roleGrantId: grant.id,
          grantedByMembershipId: locked.invitedByMembershipId ?? membership.id,
        },
      });
    }
    await tx.invitation.update({
      where: { id: locked.id },
      data: { acceptedAt: now, acceptedByUserId: invitee.userId },
    });

    await this.record(tx, orgId, invitee.userId, invitee.correlationId, {
      operation: 'member.invite.accept',
      resourceId: locked.id,
      summary: { email: locked.email, roleKey: role.key, membershipId: membership.id },
      eventType: 'invitation.accepted',
      payload: {
        invitationId: locked.id,
        membershipId: membership.id,
        userId: invitee.userId,
        roleId: role.id,
      },
    });
    await this.record(tx, orgId, invitee.userId, invitee.correlationId, {
      operation: 'grant.create',
      resourceType: 'membership_role_grant',
      resourceId: grant.id,
      summary: {
        membershipId: membership.id,
        roleKey: role.key,
        scopeType: locked.scopeType,
        scopeId: locked.scopeId,
        via: 'invitation',
      },
    });
    return {
      organizationId: orgId,
      organizationName: org.name,
      membershipId: membership.id,
      role: { key: role.key, name: role.name },
      scope: { type: locked.scopeType, id: locked.scopeId },
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Authorization
  // ---------------------------------------------------------------------------------------------

  /** The `:orgId` of the route must be the organization the caller's membership was validated for. */
  private assertOwnOrganization(actor: InviterActor, orgId: string): void {
    if (orgId.toLowerCase() !== actor.organizationId) throw resourceNotFound('Organization');
  }

  /**
   * Scopes the principal may manage invitations in: everything (an organization-level holder of
   * `member.invite`) or a set of workspaces/departments (scoped holders). Throws 403 when it is held
   * nowhere. The exact check for a concrete scope is `authorize`.
   */
  private visibleScopes(
    principal: Principal,
  ): 'all' | { departmentIds: string[]; workspaceIds: string[] } {
    if (can(principal, 'member.invite', orgResource(principal.organizationId))) return 'all';
    if (principal.status !== 'active' || principal.membershipType !== 'internal') throw forbidden();
    const departmentIds = new Set<string>();
    const workspaceIds = new Set<string>();
    const now = Date.now();
    for (const g of principal.grants) {
      if (isGrantExpired(g, now) || !g.role.permissions.includes('member.invite')) continue;
      if (g.scopeType === 'department') departmentIds.add(g.scopeId);
      else if (g.scopeType === 'workspace') workspaceIds.add(g.scopeId);
    }
    if (departmentIds.size === 0 && workspaceIds.size === 0) throw forbidden();
    return { departmentIds: [...departmentIds], workspaceIds: [...workspaceIds] };
  }

  /**
   * An inviter needs `member.invite` where the invitee will land AND must be allowed to grant that role
   * there (see {@link inviteDecision}; the same rule is checked again on acceptance). The owner role
   * is never invitable: it is handed over through ownership transfer.
   */
  private async authorize(
    actor: InviterActor,
    role: Awaited<ReturnType<InvitationsService['loadRole']>>,
    scope: InviteScope,
    invitationId: string | null,
  ): Promise<void> {
    const resource = scopeResource(actor.organizationId, scope);
    if (!can(actor.principal, 'member.invite', resource)) {
      await this.auditDenied(
        actor.organizationId,
        actor,
        invitationId,
        'no_member_invite_in_scope',
        'member.invite',
        {
          scopeType: scope.type,
        },
      );
      throw forbidden();
    }
    if (role.isSystem && role.key === 'owner') throw roleNotInvitable();
    const decision = inviteDecision(actor.principal, role, scope);
    if (decision.allowed) return;
    await this.auditDenied(
      actor.organizationId,
      actor,
      invitationId,
      decision.reason,
      'member.invite',
      {
        roleKey: role.key,
        scopeType: scope.type,
      },
    );
    throw delegationDenied(decision.reason, decision.missingPermissions);
  }

  // ---------------------------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------------------------

  /** A guest or client role: the one that opens the client portal. */
  private isGuestRole(role: Awaited<ReturnType<InvitationsService['loadRole']>>): boolean {
    return (
      (role.isSystem && role.key === 'client') ||
      role.permissions.some((rp) => rp.permission.key === 'client.portal_access')
    );
  }

  /** The organization setting "allow guest invitations" (on until an administrator turns it off). */
  private async assertGuestInvitesAllowed(tx: Tx, orgId: string): Promise<void> {
    const settings = await tx.tenantSettings.findUnique({
      where: { organizationId: orgId },
      select: { allowGuestInvites: true },
    });
    if (settings && !settings.allowGuestInvites) throw guestInvitesDisabled();
  }

  private async loadRole(actor: InviterActor, roleId: string) {
    const role = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) =>
        tx.role.findFirst({
          where: { id: roleId, organizationId: actor.organizationId },
          include: { permissions: { include: { permission: true } } },
        }),
      { db: this.db },
    );
    if (!role) throw resourceNotFound('Role');
    return role;
  }

  private async scopeExists(tx: Tx, orgId: string, scope: InviteScope): Promise<boolean> {
    if (scope.type === 'organization') return true;
    if (!scope.id) return false;
    if (scope.type === 'project') {
      const project = await tx.project.findFirst({
        where: { id: scope.id, organizationId: orgId },
        select: { id: true },
      });
      return project !== null;
    }
    const row =
      scope.type === 'workspace'
        ? await tx.workspace.findFirst({
            where: { id: scope.id, organizationId: orgId },
            select: { id: true },
          })
        : await tx.department.findFirst({
            where: { id: scope.id, organizationId: orgId },
            select: { id: true },
          });
    return row !== null;
  }

  private async assertScopeExists(tx: Tx, orgId: string, scope: InviteScope): Promise<void> {
    if (!(await this.scopeExists(tx, orgId, scope))) throw resourceNotFound(scope.type);
  }

  /** id -> display name for the workspaces/departments the given invitations point at. */
  private async scopeNames(
    tx: Tx,
    orgId: string,
    rows: { scopeType: InviteScopeType; scopeId: string | null }[],
  ): Promise<Map<string, string>> {
    const workspaceIds = rows
      .filter((r) => r.scopeType === 'workspace' && r.scopeId)
      .map((r) => r.scopeId as string);
    const departmentIds = rows
      .filter((r) => r.scopeType === 'department' && r.scopeId)
      .map((r) => r.scopeId as string);
    const projectIds = rows
      .filter((r) => r.scopeType === 'project' && r.scopeId)
      .map((r) => r.scopeId as string);
    const projects = projectIds.length
      ? await tx.project.findMany({
          where: { organizationId: orgId, id: { in: projectIds } },
          select: { id: true, title: true },
        })
      : [];
    const [workspaces, departments] = await Promise.all([
      workspaceIds.length
        ? tx.workspace.findMany({
            where: { organizationId: orgId, id: { in: workspaceIds } },
            select: { id: true, name: true },
          })
        : [],
      departmentIds.length
        ? tx.department.findMany({
            where: { organizationId: orgId, id: { in: departmentIds } },
            select: { id: true, name: true },
          })
        : [],
    ]);
    return new Map([
      ...[...workspaces, ...departments].map((s): [string, string] => [s.id, s.name]),
      ...projects.map((p): [string, string] => [p.id, p.title]),
    ]);
  }

  /**
   * Authorizes the caller for the invitation's role and scope, locks the row for the duration of the
   * transaction, runs `fn` and returns the refreshed row.
   */
  private async mutateInvitation(
    actor: InviterActor,
    invitationId: string,
    fn: (
      tx: Tx,
      locked: LockedInvitation,
      role: { id: string; key: string; name: string; guest: boolean },
    ) => Promise<void>,
  ): Promise<{ row: InvitationRow; names: Map<string, string> }> {
    this.visibleScopes(actor.principal); // 403 unless member.invite is held somewhere
    // Authorization needs the role and scope: read them first (org-filtered by RLS and the explicit where).
    const probe = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) =>
        tx.invitation.findFirst({
          where: { id: invitationId, organizationId: actor.organizationId },
          select: { roleId: true, scopeType: true, scopeId: true },
        }),
      { db: this.db },
    );
    if (!probe) throw resourceNotFound('Invitation');
    const role = await this.loadRole(actor, probe.roleId);
    await this.authorize(actor, role, { type: probe.scopeType, id: probe.scopeId }, invitationId);

    return withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const locked = await this.lock(tx, actor.organizationId, invitationId);
        if (!locked) throw resourceNotFound('Invitation');
        await fn(tx, locked, {
          id: role.id,
          key: role.key,
          name: role.name,
          guest: this.isGuestRole(role),
        });
        const row = await tx.invitation.findUniqueOrThrow({
          where: { id: invitationId },
          include: INVITE_INCLUDE,
        });
        return { row, names: await this.scopeNames(tx, actor.organizationId, [row]) };
      },
      { db: this.db },
    );
  }

  private async lock(tx: Tx, orgId: string, id: string): Promise<LockedInvitation | undefined> {
    const rows = await tx.$queryRaw<LockedInvitation[]>`
      SELECT id, email, role_id AS "roleId", token_hash AS "tokenHash",
             scope_type::text AS "scopeType", scope_id AS "scopeId",
             expires_at AS "expiresAt", accepted_at AS "acceptedAt", revoked_at AS "revokedAt",
             invited_by_membership_id AS "invitedByMembershipId"
        FROM invitations
       WHERE id = ${id}::uuid AND organization_id = ${orgId}::uuid
         FOR UPDATE`;
    return rows[0];
  }

  private async isMember(tx: Tx, orgId: string, email: string): Promise<boolean> {
    const users = await tx.user.findMany({ where: { email }, select: { id: true } });
    if (users.length === 0) return false;
    // The explicit organization filter matters: the RLS policy also lets a caller read THEIR OWN
    // memberships in other organizations.
    const membership = await tx.membership.findFirst({
      where: { organizationId: orgId, userId: { in: users.map((u) => u.id) }, removedAt: null },
      select: { id: true },
    });
    return membership !== null;
  }

  /** Audit row + outbox event in the caller's transaction: they commit or roll back with the change. */
  private async record(
    tx: Tx,
    orgId: string,
    userId: string,
    correlationId: string | undefined,
    change: {
      operation: string;
      resourceType?: string;
      resourceId: string;
      summary: Prisma.InputJsonValue;
      eventType?: string;
      payload?: Prisma.InputJsonValue;
    },
  ): Promise<void> {
    await tx.auditLog.create({
      data: {
        organizationId: orgId,
        actorUserId: userId,
        operation: change.operation,
        resourceType: change.resourceType ?? 'invitation',
        resourceId: change.resourceId,
        summary: change.summary,
        outcome: 'success',
        correlationId: correlationId ?? null,
      },
    });
    if (change.eventType) {
      await tx.outboxEvent.create({
        data: {
          organizationId: orgId,
          eventType: change.eventType,
          resourceId: change.resourceId,
          payload: change.payload ?? change.summary,
          correlationId: correlationId ?? null,
        },
      });
    }
  }

  /** Denied attempts are evidence too; written in their own transaction, never allowed to turn a 403 into a 500. */
  private async auditDenied(
    orgId: string,
    who: { userId: string; correlationId?: string | undefined },
    invitationId: string | null,
    reason: string,
    operation = 'member.invite.accept',
    extra: Record<string, string> = {},
  ): Promise<void> {
    try {
      await withTenant(
        orgId,
        who.userId,
        (tx) =>
          tx.auditLog.create({
            data: {
              organizationId: orgId,
              actorUserId: who.userId,
              operation,
              resourceType: 'invitation',
              resourceId: invitationId,
              summary: { reason, ...extra },
              outcome: 'denied',
              correlationId: who.correlationId ?? null,
            },
          }),
        { db: this.db },
      );
    } catch {
      // intentionally ignored
    }
  }

  private toDto(row: InvitationRow, now: Date, names: Map<string, string>): InvitationDto {
    return {
      id: row.id,
      email: row.email,
      role: { id: row.role.id, key: row.role.key, name: row.role.name },
      scope: {
        type: row.scopeType,
        id: row.scopeId,
        name: row.scopeId ? (names.get(row.scopeId) ?? null) : null,
      },
      status: invitationStatus(row, now),
      invitedBy: row.invitedBy
        ? { membershipId: row.invitedBy.id, name: row.invitedBy.user.displayName }
        : null,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      acceptedAt: row.acceptedAt?.toISOString() ?? null,
      revokedAt: row.revokedAt?.toISOString() ?? null,
    };
  }

  private linkFor(token: string): string {
    return `${this.config.appUrl}/invites/${token}`;
  }
}
