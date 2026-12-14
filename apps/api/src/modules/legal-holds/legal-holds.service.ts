import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';
import { orgResource } from '@plan/permissions';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { conflict, notFound, staleVersion } from '../organizations/errors.js';
import { LEGAL_HOLD_ERROR } from './legal-hold.guard.js';
import type { ListHoldsQuery, PlaceHoldBody, ReleaseHoldBody } from './legal-holds.schemas.js';

type Row = Awaited<ReturnType<Tx['legalHold']['findFirstOrThrow']>>;

export interface LegalHoldDto {
  id: string;
  scope: 'project' | 'user';
  subject: { id: string; label: string; detail: string | null };
  reason: string;
  status: 'active' | 'released';
  placedAt: string;
  placedByMembershipId: string;
  releasedAt: string | null;
  releaseReason: string | null;
  version: number;
}

const isUnique = (e: unknown): boolean => {
  const x = e as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = x?.code ?? x?.cause?.code;
  return code === 'P2002' || code === '23505';
};

/**
 * Legal holds: an administrator (`legal_hold.manage`) places a hold on one project or one user's data and releases it
 * again with a reason. Both are audited. While a hold is active every deletion path of the held data refuses
 * (`assertNoLegalHold`) and the worker's retention purge skips it.
 */
@Injectable()
export class LegalHoldsService {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  private run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  private async toDtos(tx: Tx, actor: Actor, rows: Row[]): Promise<LegalHoldDto[]> {
    const org = actor.organizationId;
    const projectIds = rows.flatMap((r) => (r.projectId ? [r.projectId] : []));
    const userIds = rows.flatMap((r) => (r.userId ? [r.userId] : []));
    const [projects, members] = await Promise.all([
      projectIds.length
        ? tx.project.findMany({
            where: { organizationId: org, id: { in: projectIds } },
            select: { id: true, code: true, title: true },
          })
        : [],
      userIds.length
        ? tx.membership.findMany({
            where: { organizationId: org, userId: { in: userIds } },
            select: { userId: true, user: { select: { displayName: true, email: true } } },
          })
        : [],
    ]);
    const p = new Map(projects.map((x) => [x.id, x]));
    const m = new Map(members.map((x) => [x.userId, x.user]));
    return rows.map((r) => {
      const proj = r.projectId ? p.get(r.projectId) : undefined;
      const user = r.userId ? m.get(r.userId) : undefined;
      return {
        id: r.id,
        scope: r.scope as 'project' | 'user',
        subject: r.projectId
          ? { id: r.projectId, label: proj?.title ?? '', detail: proj?.code ?? null }
          : { id: r.userId ?? '', label: user?.displayName ?? '', detail: user?.email ?? null },
        reason: r.reason,
        status: r.status as 'active' | 'released',
        placedAt: r.placedAt.toISOString(),
        placedByMembershipId: r.placedByMembershipId,
        releasedAt: r.releasedAt?.toISOString() ?? null,
        releaseReason: r.releaseReason,
        version: r.version,
      };
    });
  }

  async list(actor: Actor, q: ListHoldsQuery): Promise<{ items: LegalHoldDto[] }> {
    authorize(actor.principal, 'legal_hold.manage', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      const rows = await tx.legalHold.findMany({
        where: {
          organizationId: actor.organizationId,
          ...(q.status === 'all' ? {} : { status: q.status }),
        },
        orderBy: [{ placedAt: 'desc' }, { id: 'desc' }],
        take: 200,
      });
      return { items: await this.toDtos(tx, actor, rows) };
    });
  }

  async place(actor: Actor, body: PlaceHoldBody): Promise<LegalHoldDto> {
    authorize(actor.principal, 'legal_hold.manage', orgResource(actor.organizationId));
    try {
      return await this.run(actor, async (tx) => {
        const org = actor.organizationId;
        if (body.scope === 'project') {
          const p = await tx.project.findFirst({
            where: { id: body.projectId, organizationId: org },
            select: { id: true },
          });
          if (!p) throw notFound('Project');
        } else {
          const m = await tx.membership.findFirst({
            where: { organizationId: org, userId: body.userId },
            select: { id: true },
          });
          if (!m) throw notFound('User');
        }
        const row = await tx.legalHold.create({
          data: {
            organizationId: org,
            scope: body.scope,
            ...(body.scope === 'project' ? { projectId: body.projectId } : { userId: body.userId }),
            reason: body.reason,
            placedByMembershipId: actor.membershipId,
          },
        });
        await recordChange(tx, actor, {
          operation: 'legal_hold.place',
          resourceType: 'legal_hold',
          resourceId: row.id,
          summary: {
            scope: body.scope,
            subjectId: body.scope === 'project' ? body.projectId : body.userId,
            reason: body.reason,
          },
        });
        return (await this.toDtos(tx, actor, [row]))[0]!;
      });
    } catch (e) {
      if (isUnique(e))
        throw conflict(LEGAL_HOLD_ERROR.ALREADY_HELD, 'This data is already under a legal hold');
      throw e;
    }
  }

  async release(actor: Actor, id: string, body: ReleaseHoldBody): Promise<LegalHoldDto> {
    authorize(actor.principal, 'legal_hold.manage', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      const org = actor.organizationId;
      const row = await tx.legalHold.findFirst({ where: { id, organizationId: org } });
      if (!row) throw notFound('Legal hold');
      if (row.status === 'released')
        throw conflict(LEGAL_HOLD_ERROR.RELEASED, 'This legal hold was already released');
      if (row.version !== body.expectedVersion) throw staleVersion('Legal hold');
      const res = await tx.legalHold.updateMany({
        where: { id, organizationId: org, version: row.version, status: 'active' },
        data: {
          status: 'released',
          releasedAt: new Date(),
          releasedByMembershipId: actor.membershipId,
          releaseReason: body.reason,
        },
      });
      if (res.count !== 1) throw staleVersion('Legal hold');
      const next = await tx.legalHold.findFirstOrThrow({ where: { id, organizationId: org } });
      await recordChange(tx, actor, {
        operation: 'legal_hold.release',
        resourceType: 'legal_hold',
        resourceId: id,
        summary: { scope: row.scope, reason: body.reason },
      });
      return (await this.toDtos(tx, actor, [next]))[0]!;
    });
  }
}
