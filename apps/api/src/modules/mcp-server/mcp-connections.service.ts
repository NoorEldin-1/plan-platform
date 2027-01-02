import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';
import { isActiveOwner } from '@plan/permissions';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize, departmentResource } from '../organizations/authz.js';
import { notFound, ownerProtected } from '../organizations/errors.js';
import { loadOwnerSnapshots } from '../organizations/owner-protection.js';
import type { McpScope } from './mcp-tokens.service.js';

/** Connections nobody used for this long are not listed (their session has ended by then). */
const LISTED_FOR_MS = 60 * 86_400_000;
const TOUCH_EVERY_MS = 60_000;
const MAX_SESSION_ID = 128;

export interface McpConnectionDto {
  id: string;
  clientName: string | null;
  firstUsedAt: string;
  lastUsedAt: string;
}

/** One way a member's AI apps can reach the organization, as an administrator sees it. */
export interface McpMemberAccessDto {
  kind: 'connection' | 'token';
  id: string;
  name: string | null;
  scopes: McpScope[];
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

type AccessRow = {
  kind: string;
  id: string;
  name: string | null;
  scopes: string[];
  created_at: Date;
  last_used_at: Date | null;
  expires_at: Date | null;
};
type RevokedRow = { kind: string; id: string; name: string | null };

/**
 * AI apps connected over OAuth. The server keeps no session of its own, so a connection is the identity provider's
 * session id (`sid`, unchanged when the app refreshes its token): cutting it refuses every later token of that
 * sign-in at once. Somebody else's rows are reachable only through two database functions, after `member.suspend`
 * has been checked here.
 */
@Injectable()
export class McpConnectionsService {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  /** Overridable in tests. */
  clock: () => Date = () => new Date();

  /**
   * Records the use of a session and says whether it may go on. `cut`: somebody disconnected it. `null`: the token
   * names no usable session, so it could never be disconnected and is refused.
   */
  async touch(
    organizationId: string,
    userId: string,
    sessionId: unknown,
    clientName?: string,
  ): Promise<{ cut: boolean; clientName: string | null } | null> {
    if (typeof sessionId !== 'string' || !sessionId || sessionId.length > MAX_SESSION_ID)
      return null;
    const now = this.clock();
    return withTenant(
      organizationId,
      userId,
      async (tx) => {
        const key = { organizationId, userId, sessionId };
        const where = { organizationId_userId_sessionId: key };
        let row = await tx.mcpConnection.findUnique({ where });
        if (row?.revokedAt) return { cut: true, clientName: row.clientName };
        const renamed = clientName !== undefined && clientName !== row?.clientName;
        if (!row || renamed || now.getTime() - row.lastUsedAt.getTime() > TOUCH_EVERY_MS)
          row = await tx.mcpConnection.upsert({
            where,
            create: { ...key, clientName: clientName ?? null, firstUsedAt: now, lastUsedAt: now },
            update: { lastUsedAt: now, ...(renamed ? { clientName } : {}) },
          });
        return { cut: row.revokedAt !== null, clientName: row.clientName };
      },
      { db: this.db },
    );
  }

  /** Whether the person's login is disabled at the identity provider. */
  async isDisabled(userId: string): Promise<boolean> {
    const user = await this.db.user.findUnique({
      where: { id: userId },
      select: { disabledAt: true },
    });
    return !user || user.disabledAt !== null;
  }

  async list(actor: Actor): Promise<{ items: McpConnectionDto[] }> {
    const rows = await this.tx(actor, (tx) =>
      tx.mcpConnection.findMany({
        where: {
          organizationId: actor.organizationId,
          userId: actor.userId,
          revokedAt: null,
          lastUsedAt: { gt: this.listedSince() },
        },
        orderBy: [{ lastUsedAt: 'desc' }, { id: 'asc' }],
        take: 50,
      }),
    );
    return {
      items: rows.map((r) => ({
        id: r.id,
        clientName: r.clientName,
        firstUsedAt: r.firstUsedAt.toISOString(),
        lastUsedAt: r.lastUsedAt.toISOString(),
      })),
    };
  }

  /** Cuts one of the caller's own connections. Someone else's (or an unknown id) is 404. */
  async revoke(actor: Actor, id: string): Promise<{ id: string }> {
    await this.tx(actor, async (tx) => {
      const where = { id, organizationId: actor.organizationId, userId: actor.userId };
      const row = await tx.mcpConnection.findFirst({ where });
      if (!row) throw notFound('Connection');
      const cut = await tx.mcpConnection.updateMany({
        where: { ...where, revokedAt: null },
        data: { revokedAt: this.clock() },
      });
      if (cut.count === 0) return;
      await recordChange(tx, actor, {
        operation: 'mcp_connection.revoke',
        resourceType: 'mcp_connection',
        resourceId: id,
        summary: { clientName: row.clientName },
      });
    });
    return { id };
  }

  /** What a member's AI apps can still use here. */
  async listOfMember(actor: Actor, membershipId: string): Promise<{ items: McpMemberAccessDto[] }> {
    return this.tx(actor, async (tx) => {
      const userId = await this.loadManageable(tx, actor, membershipId);
      const rows = await tx.$queryRaw<AccessRow[]>`
        SELECT * FROM plan_mcp_member_access(${userId}::uuid, ${this.clock()}::timestamptz, ${this.listedSince()}::timestamptz)`;
      return {
        items: rows.map((r) => ({
          kind: r.kind === 'token' ? 'token' : 'connection',
          id: r.id,
          name: r.name,
          scopes: r.scopes.filter((s): s is McpScope => s === 'read' || s === 'write'),
          createdAt: r.created_at.toISOString(),
          lastUsedAt: r.last_used_at?.toISOString() ?? null,
          expiresAt: r.expires_at?.toISOString() ?? null,
        })),
      };
    });
  }

  /** Cuts one token or connection of a member, or all of them without `id`. */
  async revokeOfMember(
    actor: Actor,
    membershipId: string,
    id?: string,
  ): Promise<{ revoked: number }> {
    return this.tx(actor, async (tx) => {
      const userId = await this.loadManageable(tx, actor, membershipId);
      const revoked = await this.cut(tx, actor, membershipId, userId, 'administrator', id);
      if (id && revoked === 0) throw notFound('Connection');
      return { revoked };
    });
  }

  /** Suspension and removal end the access of the person's AI apps too, in the same transaction. */
  async onMemberSuspended(tx: Tx, actor: Actor, membershipId: string): Promise<void> {
    const member = await tx.membership.findUniqueOrThrow({
      where: { id: membershipId },
      select: { userId: true },
    });
    await this.cut(tx, actor, membershipId, member.userId, 'member_suspended');
  }

  private async cut(
    tx: Tx,
    actor: Actor,
    membershipId: string,
    userId: string,
    reason: 'administrator' | 'member_suspended',
    id?: string,
  ): Promise<number> {
    const rows = await tx.$queryRaw<RevokedRow[]>`
      SELECT * FROM plan_mcp_revoke_member_access(${userId}::uuid, ${id ?? null}::uuid, ${this.clock()}::timestamptz)`;
    if (rows.length > 0)
      await recordChange(tx, actor, {
        operation: 'member.mcp_access_revoke',
        resourceType: 'membership',
        resourceId: membershipId,
        summary: {
          reason,
          revoked: rows.slice(0, 50).map((r) => ({ kind: r.kind, id: r.id, name: r.name })),
        },
      });
    return rows.length;
  }

  /** The user of a member whom the caller may suspend; the same rules as suspending them. */
  private async loadManageable(tx: Tx, actor: Actor, membershipId: string): Promise<string> {
    const member = await tx.membership.findFirst({
      where: { id: membershipId, organizationId: actor.organizationId, removedAt: null },
      select: { userId: true, departmentId: true },
    });
    if (!member) throw notFound('Member');
    authorize(
      actor.principal,
      'member.suspend',
      departmentResource(actor.organizationId, member.departmentId),
    );
    const target = (await loadOwnerSnapshots(tx, actor.organizationId, membershipId)).find(
      (m) => m.membershipId === membershipId,
    );
    if (target && isActiveOwner(target) && !isActiveOwner(actor.principal)) throw ownerProtected();
    return member.userId;
  }

  private listedSince(): Date {
    return new Date(this.clock().getTime() - LISTED_FOR_MS);
  }

  private tx<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }
}
