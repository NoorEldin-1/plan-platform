import { Inject, Injectable, Logger } from '@nestjs/common';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';
import { toPrincipal } from '@plan/permissions';
import type { ActiveOrganization } from '../../auth/auth.types.js';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import {
  isPlatformOperator,
  SUPPORT_ACCESS_CONFIG,
  SUPPORT_SCOPABLE_PERMISSIONS,
  type SupportAccessConfig,
} from './support-access.config.js';
import {
  alreadyOpen,
  auditUnavailable,
  grantNotFound,
  hoursExceeded,
  notActive,
  notPending,
  operatorRequired,
  organizationNotFound,
  scopeInvalid,
} from './support-access.errors.js';
import type {
  ApproveSupportRequestBody,
  CreateSupportRequestBody,
} from './support-access.schemas.js';

export type SupportAccessStatus = 'requested' | 'active' | 'denied' | 'revoked' | 'expired';

export interface SupportGrantDto {
  id: string;
  status: SupportAccessStatus;
  reason: string;
  requestedBy: { userId: string; email: string | null; displayName: string | null };
  requestedScope: string[];
  requestedHours: number;
  scope: string[];
  decidedByUserId: string | null;
  decidedAt: string | null;
  expiresAt: string | null;
  endedAt: string | null;
  createdAt: string;
  version: number;
}

/** What every member of the organization sees while support access is active (the banner). */
export interface ActiveSupportAccessDto {
  active: { id: string; expiresAt: string; scope: string[] }[];
}

type GrantRow = Awaited<ReturnType<Tx['supportAccessGrant']['findFirstOrThrow']>>;

const HOUR_MS = 3_600_000;
const RESOURCE = 'support_access_grant';

function prismaCode(error: unknown): string | undefined {
  const e = error as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = e?.code ?? e?.cause?.code;
  return typeof code === 'string' ? code : undefined;
}

/** Support access: explicit, time-limited, scoped and audited operator access to one organization (spec p.16). */
@Injectable()
export class SupportAccessService {
  private readonly logger = new Logger(SupportAccessService.name);

  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(SUPPORT_ACCESS_CONFIG) private readonly config: SupportAccessConfig,
  ) {}

  get maxHours(): number {
    return this.config.maxHours;
  }

  private checkScope(scope: readonly string[]): string[] {
    const unique = [...new Set(scope)].sort();
    const invalid = unique.filter((p) => !SUPPORT_SCOPABLE_PERMISSIONS.includes(p));
    if (invalid.length) throw scopeInvalid(invalid);
    return unique;
  }

  /** A platform operator asks one organization for access. Audited in that organization. */
  async request(
    caller: { userId: string; claims: Record<string, unknown>; correlationId?: string },
    body: CreateSupportRequestBody,
  ): Promise<SupportGrantDto> {
    if (!isPlatformOperator(caller.claims, this.config.operatorRole)) throw operatorRequired();
    if (body.hours > this.config.maxHours) throw hoursExceeded(this.config.maxHours);
    const scope = this.checkScope(body.scope);
    const actor: Actor = {
      userId: caller.userId,
      organizationId: body.organizationId,
      membershipId: caller.userId,
      principal: {
        userId: caller.userId,
        organizationId: body.organizationId,
        membershipId: caller.userId,
        status: 'active',
        membershipType: 'support',
        grants: [],
      },
      ...(caller.correlationId ? { correlationId: caller.correlationId } : {}),
    };
    try {
      const row = await withTenant(
        body.organizationId,
        caller.userId,
        async (tx) => {
          const org = await tx.organization.findUnique({
            where: { id: body.organizationId },
            select: { id: true },
          });
          if (!org) throw organizationNotFound();
          const created = await tx.supportAccessGrant.create({
            data: {
              organizationId: body.organizationId,
              requestedByUserId: caller.userId,
              reason: body.reason,
              requestedScope: scope,
              requestedHours: body.hours,
            },
          });
          await recordChange(tx, actor, {
            operation: 'support_access.request',
            resourceType: RESOURCE,
            resourceId: created.id,
            summary: { grantId: created.id, scope, hours: body.hours, reason: body.reason },
          });
          return created;
        },
        { db: this.db },
      );
      return this.toDto(row, new Map());
    } catch (error) {
      if (prismaCode(error) === 'P2002' || prismaCode(error) === '23505') throw alreadyOpen();
      if (prismaCode(error) === 'P2003' || prismaCode(error) === '23503')
        throw organizationNotFound();
      throw error;
    }
  }

  async list(
    actor: Actor,
  ): Promise<{ grants: SupportGrantDto[]; maxHours: number; scopable: readonly string[] }> {
    const rows = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) =>
        tx.supportAccessGrant.findMany({
          where: { organizationId: actor.organizationId },
          orderBy: { createdAt: 'desc' },
          take: 100,
        }),
      { db: this.db },
    );
    const users = await this.operators(rows.map((r) => r.requestedByUserId));
    return {
      grants: rows.map((r) => this.toDto(r, users)),
      maxHours: this.config.maxHours,
      scopable: SUPPORT_SCOPABLE_PERMISSIONS,
    };
  }

  async approve(
    actor: Actor,
    id: string,
    body: ApproveSupportRequestBody,
  ): Promise<SupportGrantDto> {
    return this.mutate(actor, id, async (tx, row, now) => {
      if (row.status !== 'requested') throw notPending();
      const hours = body.hours ?? row.requestedHours;
      if (hours > this.config.maxHours) throw hoursExceeded(this.config.maxHours);
      const scope = this.checkScope(body.scope ?? row.requestedScope);
      const outside = scope.filter((p) => !row.requestedScope.includes(p));
      if (outside.length) throw scopeInvalid(outside); // an owner may narrow the request, never widen it
      const expiresAt = new Date(now.getTime() + hours * HOUR_MS);
      const updated = await this.transition(tx, row, {
        status: 'active',
        scope,
        decidedByUserId: actor.userId,
        decidedAt: now,
        expiresAt,
      });
      await recordChange(tx, actor, {
        operation: 'support_access.grant',
        resourceType: RESOURCE,
        resourceId: row.id,
        summary: { grantId: row.id, scope, hours, expiresAt: expiresAt.toISOString() },
      });
      return updated;
    });
  }

  async deny(actor: Actor, id: string): Promise<SupportGrantDto> {
    return this.mutate(actor, id, async (tx, row, now) => {
      if (row.status !== 'requested') throw notPending();
      const updated = await this.transition(tx, row, {
        status: 'denied',
        decidedByUserId: actor.userId,
        decidedAt: now,
      });
      await recordChange(tx, actor, {
        operation: 'support_access.deny',
        resourceType: RESOURCE,
        resourceId: row.id,
        summary: { grantId: row.id },
      });
      return updated;
    });
  }

  async revoke(actor: Actor, id: string): Promise<SupportGrantDto> {
    return this.mutate(actor, id, async (tx, row, now) => {
      if (row.status !== 'active' || !row.expiresAt || row.expiresAt <= now) throw notActive();
      const updated = await this.transition(tx, row, {
        status: 'revoked',
        endedByUserId: actor.userId,
        endedAt: now,
      });
      await recordChange(tx, actor, {
        operation: 'support_access.revoke',
        resourceType: RESOURCE,
        resourceId: row.id,
        summary: { grantId: row.id },
      });
      return updated;
    });
  }

  /** Active grants of the caller's organization, for the banner every member sees. */
  async active(actor: Actor): Promise<ActiveSupportAccessDto> {
    const now = new Date();
    const rows = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) =>
        tx.supportAccessGrant.findMany({
          where: { organizationId: actor.organizationId, status: 'active', expiresAt: { gt: now } },
          orderBy: { expiresAt: 'asc' },
          select: { id: true, expiresAt: true, scope: true },
        }),
      { db: this.db },
    );
    return {
      active: rows.map((r) => ({
        id: r.id,
        expiresAt: (r.expiresAt as Date).toISOString(),
        scope: r.scope,
      })),
    };
  }

  /**
   * The acting organization of a platform operator holding an active, unexpired grant in `organizationId`, or `null`.
   * The principal carries ONLY the granted read permissions, at organization scope.
   */
  async operatorOrganization(
    userId: string,
    organizationId: string,
  ): Promise<ActiveOrganization | null> {
    const now = new Date();
    const found = await withTenant(
      organizationId,
      userId,
      async (tx) => {
        const grant = await tx.supportAccessGrant.findFirst({
          where: {
            organizationId,
            requestedByUserId: userId,
            status: 'active',
            expiresAt: { gt: now },
          },
        });
        if (!grant) return null;
        const org = await tx.organization.findUnique({ where: { id: organizationId } });
        return org && org.status === 'active' ? { grant, org } : null;
      },
      { db: this.db },
    );
    if (!found) return null;
    const { grant, org } = found;
    return {
      organizationId,
      organizationName: org.name,
      organizationSlug: org.slug,
      // No membership exists: the grant stands in for it (services that filter by membership find nothing).
      membershipId: grant.id,
      roles: [{ key: 'support_access', name: 'Support access' }],
      principal: toPrincipal(
        {
          id: grant.id,
          organizationId,
          userId,
          status: 'active',
          grants: [
            {
              id: grant.id,
              scopeType: 'organization',
              scopeId: null,
              role: {
                key: 'support_access',
                name: 'Support access',
                isSystem: false,
                permissions: grant.scope.map((key) => ({ permission: { key } })),
              },
            },
          ],
        },
        { membershipType: 'support' },
      ),
      supportGrant: {
        id: grant.id,
        expiresAt: (grant.expiresAt as Date).toISOString(),
        scope: grant.scope,
      },
    };
  }

  /**
   * Audit rows of a request made under a grant (`support_access.use`, with the grant id). `phase: 'start'` is
   * written BEFORE the request is served and throws when it cannot be written (the caller refuses the request);
   * the `end` row carries the final status and never throws (the response is already on its way).
   */
  async auditUse(entry: {
    organizationId: string;
    userId: string;
    grantId: string;
    method: string;
    path: string;
    phase: 'start' | 'end';
    status?: number;
    outcome: 'success' | 'failure' | 'denied';
    correlationId?: string;
  }): Promise<void> {
    try {
      await withTenant(
        entry.organizationId,
        entry.userId,
        (tx) =>
          tx.auditLog.create({
            data: {
              organizationId: entry.organizationId,
              actorUserId: entry.userId,
              operation: 'support_access.use',
              resourceType: RESOURCE,
              resourceId: entry.grantId,
              summary: {
                grantId: entry.grantId,
                method: entry.method,
                path: entry.path,
                phase: entry.phase,
                ...(entry.status !== undefined ? { status: entry.status } : {}),
              },
              outcome: entry.outcome,
              correlationId: entry.correlationId ?? null,
            },
          }),
        { db: this.db },
      );
    } catch (error) {
      this.logger.error(
        `support access audit failed for grant ${entry.grantId}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
      if (entry.phase === 'start') throw auditUnavailable();
    }
  }

  private async mutate(
    actor: Actor,
    id: string,
    fn: (tx: Tx, row: GrantRow, now: Date) => Promise<GrantRow>,
  ): Promise<SupportGrantDto> {
    const row = await withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const current = await tx.supportAccessGrant.findFirst({
          where: { id, organizationId: actor.organizationId },
        });
        if (!current) throw grantNotFound();
        return fn(tx, current, new Date());
      },
      { db: this.db },
    );
    return this.toDto(row, await this.operators([row.requestedByUserId]));
  }

  /** Compare-and-set on the version: a concurrent decision loses with 409 instead of overwriting. */
  private async transition(
    tx: Tx,
    row: GrantRow,
    data: Parameters<Tx['supportAccessGrant']['update']>[0]['data'],
  ): Promise<GrantRow> {
    const { count } = await tx.supportAccessGrant.updateMany({
      where: { id: row.id, organizationId: row.organizationId, version: row.version },
      data,
    });
    if (count !== 1) throw row.status === 'requested' ? notPending() : notActive();
    return tx.supportAccessGrant.findFirstOrThrow({
      where: { id: row.id, organizationId: row.organizationId },
    });
  }

  /** Operators are not members: their name and e-mail come from the global users table. */
  private async operators(
    ids: string[],
  ): Promise<Map<string, { email: string; displayName: string }>> {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Map();
    const users = await this.db.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, email: true, displayName: true },
    });
    return new Map(users.map((u) => [u.id, { email: u.email, displayName: u.displayName }]));
  }

  private toDto(
    row: GrantRow,
    users: Map<string, { email: string; displayName: string }>,
  ): SupportGrantDto {
    const user = users.get(row.requestedByUserId);
    const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
    return {
      id: row.id,
      status: row.status as SupportAccessStatus,
      reason: row.reason,
      requestedBy: {
        userId: row.requestedByUserId,
        email: user?.email ?? null,
        displayName: user?.displayName ?? null,
      },
      requestedScope: row.requestedScope,
      requestedHours: row.requestedHours,
      scope: row.scope,
      decidedByUserId: row.decidedByUserId,
      decidedAt: iso(row.decidedAt),
      expiresAt: iso(row.expiresAt),
      endedAt: iso(row.endedAt),
      createdAt: row.createdAt.toISOString(),
      version: row.version,
    };
  }
}
