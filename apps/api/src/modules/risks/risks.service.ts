import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { notFound, staleVersion, unprocessable, ORG_ERROR } from '../organizations/errors.js';
import { ProjectsService, projectResource } from '../projects/index.js';
import type { ProjectDetailRow } from '../projects/projects.service.js';
import { riskStats, riskZone, type RiskStats, type RiskZone } from './risks.scoring.js';
import type { CreateRiskBody, RiskListQuery, UpdateRiskBody } from './risks.schemas.js';

export interface RiskDto {
  id: string;
  projectId: string;
  number: number;
  code: string;
  title: string;
  description: string | null;
  probability: number;
  impact: number;
  score: number;
  zone: RiskZone;
  owner: { membershipId: string; displayName: string };
  response: string | null;
  dueDate: string | null;
  overdue: boolean;
  status: 'open' | 'mitigated' | 'accepted' | 'closed';
  isBlocking: boolean;
  closedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface RiskListDto {
  items: RiskDto[];
  stats: RiskStats;
  canEdit: boolean;
  readOnly: boolean;
}

const dayOf = (d: Date): string => d.toISOString().slice(0, 10);
const todayUtc = (): string => new Date().toISOString().slice(0, 10);

/**
 * Risk register (task 2.6). Reading needs read access to the project; writing needs `project.update` on it
 * (the catalog describes it as "phases, milestones and risks"). The score is computed by the database.
 */
@Injectable()
export class RisksService {
  constructor(private readonly projects: ProjectsService) {}

  private async assertOwner(tx: Tx, actor: Actor, membershipId: string): Promise<void> {
    const m = await tx.membership.findFirst({
      where: { id: membershipId, organizationId: actor.organizationId, status: 'active' },
      select: { id: true },
    });
    if (!m) {
      throw unprocessable(ORG_ERROR.REFERENCE_INVALID, 'The owner is not an active member', {
        field: 'ownerMembershipId',
      });
    }
  }

  private async toDtos(
    tx: Tx,
    actor: Actor,
    rows: Awaited<ReturnType<typeof tx.risk.findMany>>,
    projectCode: string,
  ): Promise<RiskDto[]> {
    const people = await tx.membership.findMany({
      where: {
        organizationId: actor.organizationId,
        id: { in: rows.map((r) => r.ownerMembershipId) },
      },
      select: { id: true, user: { select: { displayName: true } } },
    });
    const name = new Map(people.map((p) => [p.id, p.user.displayName]));
    const today = todayUtc();
    return rows.map((r) => {
      const dueDate = r.dueDate ? dayOf(r.dueDate) : null;
      return {
        id: r.id,
        projectId: r.projectId,
        number: r.number,
        code: `${projectCode}-R${r.number}`,
        title: r.title,
        description: r.description,
        probability: r.probability,
        impact: r.impact,
        score: r.score,
        zone: riskZone(r.score),
        owner: {
          membershipId: r.ownerMembershipId,
          displayName: name.get(r.ownerMembershipId) ?? '',
        },
        response: r.response,
        dueDate,
        overdue: r.status === 'open' && dueDate !== null && dueDate < today,
        status: r.status,
        isBlocking: r.isBlocking,
        closedAt: r.closedAt?.toISOString() ?? null,
        version: r.version,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      };
    });
  }

  private canEdit(actor: Actor, project: ProjectDetailRow): boolean {
    try {
      authorize(actor.principal, 'project.update', projectResource(project));
      return project.status !== 'archived';
    } catch {
      return false;
    }
  }

  async list(actor: Actor, projectId: string, query: RiskListQuery): Promise<RiskListDto> {
    return this.projects.run(actor, async (tx) => {
      const project = await this.projects.loadReadable(tx, actor, projectId);
      const all = await tx.risk.findMany({
        where: { organizationId: actor.organizationId, projectId },
        orderBy: [{ score: 'desc' }, { number: 'asc' }],
      });
      const filtered = all.filter(
        (r) =>
          (query.status === 'all' || r.status === query.status) &&
          (query.probability === undefined || r.probability === query.probability) &&
          (query.impact === undefined || r.impact === query.impact),
      );
      return {
        items: await this.toDtos(tx, actor, filtered, project.code),
        stats: riskStats(
          all.map((r) => ({
            status: r.status,
            score: r.score,
            isBlocking: r.isBlocking,
            dueDate: r.dueDate ? dayOf(r.dueDate) : null,
          })),
          todayUtc(),
        ),
        canEdit: this.canEdit(actor, project),
        readOnly: project.status === 'archived',
      };
    });
  }

  async get(actor: Actor, id: string): Promise<RiskDto> {
    return this.projects.run(actor, async (tx) => {
      const row = await tx.risk.findFirst({ where: { id, organizationId: actor.organizationId } });
      if (!row) throw notFound('Risk');
      const project = await this.projects.loadReadable(tx, actor, row.projectId);
      return (await this.toDtos(tx, actor, [row], project.code))[0] as RiskDto;
    });
  }

  async create(actor: Actor, projectId: string, body: CreateRiskBody): Promise<RiskDto> {
    return this.projects.run(actor, async (tx) => {
      const project = await this.projects.loadWritable(tx, actor, projectId, 'project.update', {
        anyMember: true,
      });
      await this.assertOwner(tx, actor, body.ownerMembershipId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan:risks:${projectId}`}, 0))`;
      const last = await tx.risk.aggregate({
        where: { organizationId: actor.organizationId, projectId },
        _max: { number: true },
      });
      const status = body.status ?? 'open';
      const row = await tx.risk.create({
        data: {
          organizationId: actor.organizationId,
          projectId,
          number: (last._max.number ?? 0) + 1,
          title: body.title,
          description: body.description ?? null,
          probability: body.probability,
          impact: body.impact,
          ownerMembershipId: body.ownerMembershipId,
          response: body.response ?? null,
          dueDate: body.dueDate ? new Date(`${body.dueDate}T00:00:00Z`) : null,
          status,
          isBlocking: body.isBlocking ?? false,
          closedAt: status === 'closed' ? new Date() : null,
          createdByMembershipId: actor.membershipId,
        },
      });
      await recordChange(tx, actor, {
        operation: 'risk.create',
        resourceType: 'risk',
        resourceId: row.id,
        summary: {
          projectId,
          title: row.title,
          probability: row.probability,
          impact: row.impact,
          ownerMembershipId: row.ownerMembershipId,
        },
        eventType: 'risk.created',
      });
      const fresh = await tx.risk.findFirstOrThrow({ where: { id: row.id } });
      return (await this.toDtos(tx, actor, [fresh], project.code))[0] as RiskDto;
    });
  }

  async update(actor: Actor, id: string, body: UpdateRiskBody): Promise<RiskDto> {
    return this.projects.run(actor, async (tx) => {
      const row = await tx.risk.findFirst({ where: { id, organizationId: actor.organizationId } });
      if (!row) throw notFound('Risk');
      const project = await this.projects.loadWritable(tx, actor, row.projectId, 'project.update', {
        anyMember: true,
      });
      if (body.ownerMembershipId !== undefined)
        await this.assertOwner(tx, actor, body.ownerMembershipId);
      const closedAt =
        body.status === undefined
          ? undefined
          : body.status === 'closed'
            ? (row.closedAt ?? new Date())
            : null;
      const res = await tx.risk.updateMany({
        where: { id, organizationId: actor.organizationId, version: body.expectedVersion },
        data: {
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.probability !== undefined ? { probability: body.probability } : {}),
          ...(body.impact !== undefined ? { impact: body.impact } : {}),
          ...(body.ownerMembershipId !== undefined
            ? { ownerMembershipId: body.ownerMembershipId }
            : {}),
          ...(body.response !== undefined ? { response: body.response } : {}),
          ...(body.dueDate !== undefined
            ? { dueDate: body.dueDate ? new Date(`${body.dueDate}T00:00:00Z`) : null }
            : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.isBlocking !== undefined ? { isBlocking: body.isBlocking } : {}),
          ...(closedAt !== undefined ? { closedAt } : {}),
          updatedByMembershipId: actor.membershipId,
        },
      });
      if (res.count !== 1) throw staleVersion('Risk');
      const fresh = await tx.risk.findFirstOrThrow({ where: { id } });
      await recordChange(tx, actor, {
        operation: 'risk.update',
        resourceType: 'risk',
        resourceId: id,
        summary: {
          projectId: row.projectId,
          changed: Object.keys(body).filter((k) => k !== 'expectedVersion'),
          before: { status: row.status, score: row.score },
          after: { status: fresh.status, score: fresh.score },
        },
        eventType: 'risk.updated',
      });
      return (await this.toDtos(tx, actor, [fresh], project.code))[0] as RiskDto;
    });
  }

  /**
   * Read model for dashboards and project health (task 2.13): per project open / blocking / overdue counts and the
   * top open score. Call inside a tenant transaction (`withTenant`).
   */
  async projectRiskStats(
    tx: Tx,
    organizationId: string,
    projectIds: string[],
  ): Promise<(RiskStats & { projectId: string })[]> {
    const rows = await tx.risk.findMany({
      where: { organizationId, projectId: { in: projectIds } },
      select: { projectId: true, status: true, score: true, isBlocking: true, dueDate: true },
    });
    const today = todayUtc();
    return projectIds.map((projectId) => ({
      projectId,
      ...riskStats(
        rows
          .filter((r) => r.projectId === projectId)
          .map((r) => ({ ...r, dueDate: r.dueDate ? dayOf(r.dueDate) : null })),
        today,
      ),
    }));
  }
}
