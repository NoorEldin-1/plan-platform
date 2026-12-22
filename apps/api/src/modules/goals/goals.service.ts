import { Inject, Injectable } from '@nestjs/common';
import { Prisma, withTenant, type PrismaClient, type Tx } from '@plan/database';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import {
  authorize,
  departmentResource,
  holdsAnywhere,
  visibleDepartments,
} from '../organizations/authz.js';
import {
  conflict,
  forbidden,
  notFound,
  ORG_ERROR,
  staleVersion,
  unprocessable,
} from '../organizations/errors.js';
import { can, canReadProject } from '@plan/permissions';
import { dayInZone } from '../dashboards/dashboards.dates.js';
import {
  keyResultProgress,
  elapsedShare,
  objectiveProgress,
  paceOf,
  ratioString,
  worstConfidence,
  type Confidence,
  type Pace,
} from './goals.progress.js';
import type {
  CheckInBody,
  CreateKeyResultBody,
  CreateObjectiveBody,
  ObjectiveListQuery,
  UpdateKeyResultBody,
  UpdateObjectiveBody,
} from './goals.schemas.js';

export const GOAL_ERROR = {
  CLOSED: 'OBJECTIVE_CLOSED',
  NOT_ACTIVE: 'OBJECTIVE_NOT_ACTIVE',
  NEEDS_KEY_RESULT: 'OBJECTIVE_NEEDS_KEY_RESULT',
  CYCLE: 'OBJECTIVE_CYCLE',
  TOO_DEEP: 'OBJECTIVE_TOO_DEEP',
} as const;

const MAX_DEPTH = 5;
const MAX_KEY_RESULTS = 20;

type ObjectiveRow = Prisma.ObjectiveGetPayload<object>;
type KeyResultRow = Prisma.KeyResultGetPayload<object>;

export interface KeyResultDto {
  id: string;
  objectiveId: string;
  title: string;
  unit: string;
  startValue: string;
  targetValue: string;
  currentValue: string;
  progress: string;
  confidence: Confidence;
  owner: { membershipId: string; displayName: string };
  canCheckIn: boolean;
  version: number;
  updatedAt: string;
}

export interface GoalProjectDto {
  id: string;
  code: string;
  title: string;
  titleAr: string | null;
  status: string;
  targetDate: string;
  /** Completed share of the project's live tasks; null while it has none. */
  progress: string | null;
  overdueTasks: number;
}

export interface ObjectiveDto {
  id: string;
  title: string;
  description: string | null;
  owner: { membershipId: string; displayName: string };
  department: { id: string; name: string } | null;
  parentObjectiveId: string | null;
  periodStart: string;
  periodEnd: string;
  status: 'draft' | 'active' | 'closed';
  progress: string | null;
  /** What `progress` is measured from: the key results, or the linked projects while there are none. */
  progressSource: 'key_results' | 'projects' | null;
  /** The share of the period that has passed. */
  expected: string;
  /** Progress against the calendar, for active goals only. */
  pace: Pace | null;
  lastCheckInAt: string | null;
  /** Linked projects the caller may open. */
  projects: GoalProjectDto[];
  confidence: Confidence | null;
  keyResultCount: number;
  canManage: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ObjectiveDetailDto extends ObjectiveDto {
  keyResults: KeyResultDto[];
  children: { id: string; title: string; status: string; progress: string | null }[];
}

export interface CheckInDto {
  id: string;
  keyResultId: string;
  value: string;
  confidence: Confidence;
  note: string | null;
  author: { membershipId: string; displayName: string };
  createdAt: string;
}

const dayOf = (d: Date): string => d.toISOString().slice(0, 10);
const asDate = (s: string): Date => new Date(`${s}T00:00:00Z`);
const num = (d: Prisma.Decimal): number => d.toNumber();
const dec = (n: number): string => n.toFixed(4);

/**
 * Goals / OKRs (task 3.13). An objective lives in a department (or the organization when it has none) and is read
 * with `goal.read` / managed with `goal.manage` AT THAT scope: lists are filtered by the departments the caller may
 * read, and every single-record call re-checks the record's own scope (an unreadable record is a 404, like a missing
 * one). A key result's owner may add check-ins with `goal.read` alone. Check-ins are append-only.
 */
@Injectable()
export class GoalsService {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  private run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  private resource(actor: Actor, o: Pick<ObjectiveRow, 'departmentId'>) {
    return departmentResource(actor.organizationId, o.departmentId);
  }
  private mayRead(actor: Actor, o: ObjectiveRow): boolean {
    return can(actor.principal, 'goal.read', this.resource(actor, o));
  }
  private mayManage(actor: Actor, o: ObjectiveRow): boolean {
    return can(actor.principal, 'goal.manage', this.resource(actor, o));
  }

  /** 404 when the objective is missing, in another organization or not readable by the caller. */
  private async loadReadable(tx: Tx, actor: Actor, id: string): Promise<ObjectiveRow> {
    const row = await tx.objective.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!row || !this.mayRead(actor, row)) throw notFound('Objective');
    return row;
  }
  private async loadManageable(tx: Tx, actor: Actor, id: string): Promise<ObjectiveRow> {
    const row = await this.loadReadable(tx, actor, id);
    authorize(actor.principal, 'goal.manage', this.resource(actor, row));
    return row;
  }

  private async assertMember(tx: Tx, actor: Actor, membershipId: string, field: string) {
    const m = await tx.membership.findFirst({
      where: { id: membershipId, organizationId: actor.organizationId, status: 'active' },
      select: { id: true },
    });
    if (!m)
      throw unprocessable(ORG_ERROR.REFERENCE_INVALID, 'The owner is not an active member', {
        field,
      });
  }

  private async assertDepartment(tx: Tx, actor: Actor, departmentId: string) {
    const d = await tx.department.findFirst({
      where: { id: departmentId, organizationId: actor.organizationId },
      select: { id: true },
    });
    if (!d)
      throw unprocessable(ORG_ERROR.REFERENCE_INVALID, 'Unknown department', {
        field: 'departmentId',
      });
  }

  /** The parent must be an objective the caller may read; no cycles, bounded depth. */
  private async assertParent(tx: Tx, actor: Actor, parentId: string, selfId: string | null) {
    const bad = () =>
      unprocessable(ORG_ERROR.REFERENCE_INVALID, 'Unknown parent objective', {
        field: 'parentObjectiveId',
      });
    let cursor: string | null = parentId;
    let depth = 0;
    let first = true;
    while (cursor) {
      if (cursor === selfId)
        throw unprocessable(
          GOAL_ERROR.CYCLE,
          'An objective cannot sit under itself or its own descendant',
        );
      const row: ObjectiveRow | null = await tx.objective.findFirst({
        where: { id: cursor, organizationId: actor.organizationId },
      });
      if (!row || (first && !this.mayRead(actor, row))) throw bad();
      first = false;
      depth += 1;
      if (depth >= MAX_DEPTH)
        throw unprocessable(
          GOAL_ERROR.TOO_DEEP,
          `Objectives nest at most ${MAX_DEPTH} levels deep`,
        );
      cursor = row.parentObjectiveId;
    }
  }

  private async names(tx: Tx, actor: Actor, ids: string[]): Promise<Map<string, string>> {
    const people = await tx.membership.findMany({
      where: { organizationId: actor.organizationId, id: { in: [...new Set(ids)] } },
      select: { id: true, user: { select: { displayName: true } } },
    });
    return new Map(people.map((p) => [p.id, p.user.displayName]));
  }

  /** Every link of the given objectives with the project's figures; `readable` says whether the caller may see it. */
  private async linkedProjects(tx: Tx, actor: Actor, objectiveIds: string[], today: string) {
    const out = new Map<
      string,
      { dto: GoalProjectDto; ratio: number | null; readable: boolean }[]
    >();
    const links = objectiveIds.length
      ? await tx.objectiveProject.findMany({
          where: { organizationId: actor.organizationId, objectiveId: { in: objectiveIds } },
          select: { objectiveId: true, projectId: true },
        })
      : [];
    const ids = [...new Set(links.map((l) => l.projectId))];
    if (ids.length === 0) return out;
    const live = {
      organizationId: actor.organizationId,
      projectId: { in: ids },
      deletedAt: null,
    };
    const [projects, counts, late] = await Promise.all([
      tx.project.findMany({
        where: { organizationId: actor.organizationId, id: { in: ids } },
        select: {
          id: true,
          code: true,
          title: true,
          titleAr: true,
          status: true,
          targetDate: true,
          organizationId: true,
          workspaceId: true,
          departmentId: true,
          ownerMembershipId: true,
          visibility: true,
          deletedAt: true,
          members: { where: { membershipId: actor.membershipId }, select: { id: true } },
        },
      }),
      tx.task.groupBy({
        by: ['projectId', 'status'],
        where: { ...live, status: { not: 'cancelled' } },
        _count: { _all: true },
      }),
      tx.task.groupBy({
        by: ['projectId'],
        where: {
          ...live,
          status: { notIn: ['completed', 'cancelled'] },
          dueDate: { lt: asDate(today) },
        },
        _count: { _all: true },
      }),
    ]);
    const byId = new Map(
      projects.map((p) => {
        const mine = counts.filter((c) => c.projectId === p.id);
        const total = mine.reduce((n, c) => n + c._count._all, 0);
        const done = mine.find((c) => c.status === 'completed')?._count._all ?? 0;
        const ratio = total > 0 ? done / total : null;
        return [
          p.id,
          {
            ratio,
            readable: canReadProject(actor.principal, p, p.members.length > 0),
            dto: {
              id: p.id,
              code: p.code,
              title: p.title,
              titleAr: p.titleAr,
              status: p.status as string,
              targetDate: dayOf(p.targetDate),
              progress: ratioString(ratio),
              overdueTasks: late.find((x) => x.projectId === p.id)?._count._all ?? 0,
            },
          },
        ] as const;
      }),
    );
    for (const l of links) {
      const p = byId.get(l.projectId);
      if (p) out.set(l.objectiveId, [...(out.get(l.objectiveId) ?? []), p]);
    }
    return out;
  }

  /** Links exactly `wanted`, leaving links to projects the caller cannot see as they are. */
  private async setProjects(tx: Tx, actor: Actor, objectiveId: string, wanted: string[]) {
    const next = new Set(wanted);
    const existing = await tx.objectiveProject.findMany({
      where: { organizationId: actor.organizationId, objectiveId },
      select: { projectId: true },
    });
    const have = new Set(existing.map((x) => x.projectId));
    const rows = await tx.project.findMany({
      where: { organizationId: actor.organizationId, id: { in: [...next, ...have] } },
      select: {
        id: true,
        organizationId: true,
        workspaceId: true,
        departmentId: true,
        ownerMembershipId: true,
        visibility: true,
        deletedAt: true,
        members: { where: { membershipId: actor.membershipId }, select: { id: true } },
      },
    });
    const readable = new Set(
      rows.filter((p) => canReadProject(actor.principal, p, p.members.length > 0)).map((p) => p.id),
    );
    if ([...next].some((id) => !readable.has(id)))
      throw unprocessable(ORG_ERROR.REFERENCE_INVALID, 'Unknown project', { field: 'projectIds' });
    const drop = [...have].filter((id) => !next.has(id) && readable.has(id));
    if (drop.length)
      await tx.objectiveProject.deleteMany({
        where: { organizationId: actor.organizationId, objectiveId, projectId: { in: drop } },
      });
    const add = [...next].filter((id) => !have.has(id));
    if (add.length)
      await tx.objectiveProject.createMany({
        data: add.map((projectId) => ({
          organizationId: actor.organizationId,
          objectiveId,
          projectId,
        })),
      });
  }

  private krDto(
    actor: Actor,
    o: ObjectiveRow,
    k: KeyResultRow,
    names: Map<string, string>,
  ): KeyResultDto {
    const progress = keyResultProgress(num(k.startValue), num(k.targetValue), num(k.currentValue));
    return {
      id: k.id,
      objectiveId: k.objectiveId,
      title: k.title,
      unit: k.unit,
      startValue: dec(num(k.startValue)),
      targetValue: dec(num(k.targetValue)),
      currentValue: dec(num(k.currentValue)),
      progress: progress.toFixed(4),
      confidence: k.confidence as Confidence,
      owner: {
        membershipId: k.ownerMembershipId,
        displayName: names.get(k.ownerMembershipId) ?? '',
      },
      canCheckIn:
        o.status === 'active' &&
        (this.mayManage(actor, o) || k.ownerMembershipId === actor.membershipId),
      version: k.version,
      updatedAt: k.updatedAt.toISOString(),
    };
  }

  private async objectiveDtos(
    tx: Tx,
    actor: Actor,
    rows: ObjectiveRow[],
  ): Promise<{
    dtos: ObjectiveDto[];
    krs: Map<string, KeyResultRow[]>;
    names: Map<string, string>;
  }> {
    const krRows = rows.length
      ? await tx.keyResult.findMany({
          where: {
            organizationId: actor.organizationId,
            objectiveId: { in: rows.map((r) => r.id) },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        })
      : [];
    const krs = new Map<string, KeyResultRow[]>();
    for (const k of krRows) krs.set(k.objectiveId, [...(krs.get(k.objectiveId) ?? []), k]);
    const departmentIds = [
      ...new Set(rows.flatMap((r) => (r.departmentId ? [r.departmentId] : []))),
    ];
    const departments = departmentIds.length
      ? await tx.department.findMany({
          where: { organizationId: actor.organizationId, id: { in: departmentIds } },
          select: { id: true, name: true },
        })
      : [];
    const dept = new Map(departments.map((d) => [d.id, d.name]));
    const names = await this.names(tx, actor, [
      ...rows.map((r) => r.ownerMembershipId),
      ...krRows.map((k) => k.ownerMembershipId),
    ]);
    const org = await tx.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
      select: { timeZone: true },
    });
    const today = dayInZone(new Date(), org.timeZone);
    const linked = await this.linkedProjects(
      tx,
      actor,
      rows.map((r) => r.id),
      today,
    );
    const checkIns = krRows.length
      ? await tx.keyResultCheckIn.groupBy({
          by: ['keyResultId'],
          where: {
            organizationId: actor.organizationId,
            keyResultId: { in: krRows.map((k) => k.id) },
          },
          _max: { createdAt: true },
        })
      : [];
    const lastCheckIn = new Map(checkIns.map((c) => [c.keyResultId, c._max.createdAt]));
    const dtos = rows.map((r): ObjectiveDto => {
      const own = krs.get(r.id) ?? [];
      const projects = linked.get(r.id) ?? [];
      const measured = projects.flatMap((p) => (p.ratio === null ? [] : [p.ratio]));
      const source = own.length ? 'key_results' : measured.length ? 'projects' : null;
      const progress = objectiveProgress(
        own.length
          ? own.map((k) =>
              keyResultProgress(num(k.startValue), num(k.targetValue), num(k.currentValue)),
            )
          : measured,
      );
      const start = dayOf(r.periodStart);
      const end = dayOf(r.periodEnd);
      const last = own
        .flatMap((k) => lastCheckIn.get(k.id) ?? [])
        .sort((a, b) => b.getTime() - a.getTime())[0];
      return {
        id: r.id,
        title: r.title,
        description: r.description,
        owner: {
          membershipId: r.ownerMembershipId,
          displayName: names.get(r.ownerMembershipId) ?? '',
        },
        department: r.departmentId
          ? { id: r.departmentId, name: dept.get(r.departmentId) ?? '' }
          : null,
        parentObjectiveId: r.parentObjectiveId,
        periodStart: dayOf(r.periodStart),
        periodEnd: dayOf(r.periodEnd),
        status: r.status as ObjectiveDto['status'],
        progress: ratioString(progress),
        progressSource: source,
        expected: elapsedShare(start, end, today).toFixed(4),
        pace: r.status === 'active' ? paceOf(progress, start, end, today) : null,
        lastCheckInAt: last?.toISOString() ?? null,
        projects: projects.filter((p) => p.readable).map((p) => p.dto),
        confidence: worstConfidence(own.map((k) => k.confidence as Confidence)),
        keyResultCount: own.length,
        canManage: this.mayManage(actor, r) && r.status !== 'closed',
        version: r.version,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      };
    });
    return { dtos, krs, names };
  }

  // ---- objectives --------------------------------------------------------------------------------

  async list(
    actor: Actor,
    query: ObjectiveListQuery,
  ): Promise<{ items: ObjectiveDto[]; canCreate: boolean }> {
    return this.run(actor, async (tx) => {
      const visible = visibleDepartments(actor.principal, ['goal.read']);
      if (visible !== 'all' && visible.departmentIds.length === 0)
        return { items: [], canCreate: false };
      let ids: string[] | undefined;
      if (query.q) {
        // Full-text search. The permission filter (and the other filters) are part of the query, so the LIMIT only
        // ever cuts readable matches: unreadable ones cannot crowd readable ones out.
        const readSql =
          visible === 'all'
            ? Prisma.sql`TRUE`
            : Prisma.sql`o."department_id" = ANY(${visible.departmentIds}::uuid[])`;
        const hits = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
          SELECT o."id"::text AS id FROM "objectives" o
          WHERE o."organization_id" = ${actor.organizationId}::uuid
            AND o."search_vector" @@ websearch_to_tsquery('simple'::regconfig, ${query.q})
            AND ${readSql}
            ${query.status === 'all' ? Prisma.empty : Prisma.sql`AND o."status" = ${query.status}`}
            ${query.departmentId ? Prisma.sql`AND o."department_id" = ${query.departmentId}::uuid` : Prisma.empty}
          ORDER BY ts_rank_cd(o."search_vector", websearch_to_tsquery('simple'::regconfig, ${query.q})) DESC, o."id"
          LIMIT 200`);
        ids = hits.map((h) => h.id);
      }
      const rows = await tx.objective.findMany({
        where: {
          organizationId: actor.organizationId,
          ...(visible === 'all' ? {} : { departmentId: { in: visible.departmentIds } }),
          ...(query.status === 'all' ? {} : { status: query.status }),
          ...(query.departmentId ? { departmentId: query.departmentId } : {}),
          ...(ids ? { id: { in: ids } } : {}),
        },
        orderBy: [{ periodStart: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
        take: 200,
      });
      // Defence in depth: the per-record rule is the source of truth.
      const readable = rows.filter((r) => this.mayRead(actor, r));
      const { dtos } = await this.objectiveDtos(tx, actor, readable);
      return { items: dtos, canCreate: holdsAnywhere(actor.principal, 'goal.manage') };
    });
  }

  async get(actor: Actor, id: string): Promise<ObjectiveDetailDto> {
    return this.run(actor, async (tx) => {
      const row = await this.loadReadable(tx, actor, id);
      const { dtos, krs, names } = await this.objectiveDtos(tx, actor, [row]);
      const kids = await tx.objective.findMany({
        where: { organizationId: actor.organizationId, parentObjectiveId: id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      const readableKids = kids.filter((k) => this.mayRead(actor, k));
      const kid = await this.objectiveDtos(tx, actor, readableKids);
      return {
        ...(dtos[0] as ObjectiveDto),
        keyResults: (krs.get(id) ?? []).map((k) => this.krDto(actor, row, k, names)),
        children: kid.dtos.map((c) => ({
          id: c.id,
          title: c.title,
          status: c.status,
          progress: c.progress,
        })),
      };
    });
  }

  async create(actor: Actor, body: CreateObjectiveBody): Promise<ObjectiveDetailDto> {
    authorize(
      actor.principal,
      'goal.manage',
      departmentResource(actor.organizationId, body.departmentId),
    );
    return this.run(actor, async (tx) => {
      const owner = body.ownerMembershipId ?? actor.membershipId;
      await this.assertMember(tx, actor, owner, 'ownerMembershipId');
      if (body.departmentId) await this.assertDepartment(tx, actor, body.departmentId);
      if (body.parentObjectiveId) await this.assertParent(tx, actor, body.parentObjectiveId, null);
      const row = await tx.objective.create({
        data: {
          organizationId: actor.organizationId,
          title: body.title,
          description: body.description ?? null,
          ownerMembershipId: owner,
          departmentId: body.departmentId ?? null,
          parentObjectiveId: body.parentObjectiveId ?? null,
          periodStart: asDate(body.periodStart),
          periodEnd: asDate(body.periodEnd),
          createdByMembershipId: actor.membershipId,
        },
      });
      if (body.projectIds?.length) await this.setProjects(tx, actor, row.id, body.projectIds);
      await recordChange(tx, actor, {
        operation: 'objective.create',
        resourceType: 'objective',
        resourceId: row.id,
        summary: { title: row.title, departmentId: row.departmentId, ownerMembershipId: owner },
        eventType: 'objective.created',
      });
      return this.detailOf(tx, actor, row.id);
    });
  }

  private async detailOf(tx: Tx, actor: Actor, id: string): Promise<ObjectiveDetailDto> {
    const row = await tx.objective.findFirstOrThrow({
      where: { id, organizationId: actor.organizationId },
    });
    const { dtos, krs, names } = await this.objectiveDtos(tx, actor, [row]);
    return {
      ...(dtos[0] as ObjectiveDto),
      keyResults: (krs.get(id) ?? []).map((k) => this.krDto(actor, row, k, names)),
      children: [],
    };
  }

  async update(actor: Actor, id: string, body: UpdateObjectiveBody): Promise<ObjectiveDetailDto> {
    return this.run(actor, async (tx) => {
      const row = await this.loadManageable(tx, actor, id);
      if (row.status === 'closed')
        throw conflict(GOAL_ERROR.CLOSED, 'A closed objective can no longer be changed');
      if (body.ownerMembershipId)
        await this.assertMember(tx, actor, body.ownerMembershipId, 'ownerMembershipId');
      if (body.parentObjectiveId) await this.assertParent(tx, actor, body.parentObjectiveId, id);
      const start = body.periodStart ?? dayOf(row.periodStart);
      const end = body.periodEnd ?? dayOf(row.periodEnd);
      if (end < start)
        throw unprocessable(
          ORG_ERROR.VALIDATION_FAILED,
          'The period must not end before it starts',
          {
            field: 'periodEnd',
          },
        );
      if (body.status === 'active' && row.status !== 'active') {
        const n = await tx.keyResult.count({
          where: { organizationId: actor.organizationId, objectiveId: id },
        });
        const linked = body.projectIds
          ? body.projectIds.length
          : await tx.objectiveProject.count({
              where: { organizationId: actor.organizationId, objectiveId: id },
            });
        if (n + linked === 0)
          throw unprocessable(
            GOAL_ERROR.NEEDS_KEY_RESULT,
            'Add a key result or link a project before activating the objective',
          );
      }
      const res = await tx.objective.updateMany({
        where: { id, organizationId: actor.organizationId, version: body.expectedVersion },
        data: {
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.ownerMembershipId !== undefined
            ? { ownerMembershipId: body.ownerMembershipId }
            : {}),
          ...(body.parentObjectiveId !== undefined
            ? { parentObjectiveId: body.parentObjectiveId }
            : {}),
          ...(body.periodStart !== undefined ? { periodStart: asDate(body.periodStart) } : {}),
          ...(body.periodEnd !== undefined ? { periodEnd: asDate(body.periodEnd) } : {}),
          ...(body.status !== undefined
            ? { status: body.status, closedAt: body.status === 'closed' ? new Date() : null }
            : {}),
        },
      });
      if (res.count !== 1) throw staleVersion('Objective');
      if (body.projectIds) await this.setProjects(tx, actor, id, body.projectIds);
      await recordChange(tx, actor, {
        operation: 'objective.update',
        resourceType: 'objective',
        resourceId: id,
        summary: {
          changed: Object.keys(body).filter((k) => k !== 'expectedVersion'),
          before: { status: row.status },
          after: { status: body.status ?? row.status },
        },
        eventType: 'objective.updated',
      });
      return this.detailOf(tx, actor, id);
    });
  }

  // ---- key results -------------------------------------------------------------------------------

  async addKeyResult(
    actor: Actor,
    objectiveId: string,
    body: CreateKeyResultBody,
  ): Promise<KeyResultDto> {
    return this.run(actor, async (tx) => {
      const o = await this.loadManageable(tx, actor, objectiveId);
      if (o.status === 'closed')
        throw conflict(GOAL_ERROR.CLOSED, 'A closed objective can no longer be changed');
      if (body.targetValue === body.startValue)
        throw unprocessable(
          ORG_ERROR.VALIDATION_FAILED,
          'The target must differ from the start value',
          {
            field: 'targetValue',
          },
        );
      const owner = body.ownerMembershipId ?? o.ownerMembershipId;
      await this.assertMember(tx, actor, owner, 'ownerMembershipId');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan:goals:kr:${objectiveId}`}, 0))`;
      const n = await tx.keyResult.count({
        where: { organizationId: actor.organizationId, objectiveId },
      });
      if (n >= MAX_KEY_RESULTS)
        throw unprocessable(
          'KEY_RESULT_LIMIT',
          `An objective holds at most ${MAX_KEY_RESULTS} key results`,
        );
      const k = await tx.keyResult.create({
        data: {
          organizationId: actor.organizationId,
          objectiveId,
          title: body.title,
          unit: body.unit,
          startValue: body.startValue,
          targetValue: body.targetValue,
          currentValue: body.startValue,
          ownerMembershipId: owner,
        },
      });
      await recordChange(tx, actor, {
        operation: 'key_result.create',
        resourceType: 'key_result',
        resourceId: k.id,
        summary: { objectiveId, title: k.title, target: body.targetValue },
        eventType: 'key_result.created',
      });
      return this.krDto(actor, o, k, await this.names(tx, actor, [owner]));
    });
  }

  private async loadKeyResult(tx: Tx, actor: Actor, id: string) {
    const k = await tx.keyResult.findFirst({ where: { id, organizationId: actor.organizationId } });
    if (!k) throw notFound('Key result');
    const o = await this.loadReadable(tx, actor, k.objectiveId);
    return { k, o };
  }

  async updateKeyResult(
    actor: Actor,
    id: string,
    body: UpdateKeyResultBody,
  ): Promise<KeyResultDto> {
    return this.run(actor, async (tx) => {
      const { k, o } = await this.loadKeyResult(tx, actor, id);
      authorize(actor.principal, 'goal.manage', this.resource(actor, o));
      if (o.status === 'closed')
        throw conflict(GOAL_ERROR.CLOSED, 'A closed objective can no longer be changed');
      if (body.targetValue !== undefined && body.targetValue === num(k.startValue))
        throw unprocessable(
          ORG_ERROR.VALIDATION_FAILED,
          'The target must differ from the start value',
          {
            field: 'targetValue',
          },
        );
      if (body.ownerMembershipId)
        await this.assertMember(tx, actor, body.ownerMembershipId, 'ownerMembershipId');
      const res = await tx.keyResult.updateMany({
        where: { id, organizationId: actor.organizationId, version: body.expectedVersion },
        data: {
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.targetValue !== undefined ? { targetValue: body.targetValue } : {}),
          ...(body.ownerMembershipId !== undefined
            ? { ownerMembershipId: body.ownerMembershipId }
            : {}),
        },
      });
      if (res.count !== 1) throw staleVersion('Key result');
      const fresh = await tx.keyResult.findFirstOrThrow({ where: { id } });
      await recordChange(tx, actor, {
        operation: 'key_result.update',
        resourceType: 'key_result',
        resourceId: id,
        summary: {
          objectiveId: o.id,
          changed: Object.keys(body).filter((x) => x !== 'expectedVersion'),
        },
        eventType: 'key_result.updated',
      });
      return this.krDto(actor, o, fresh, await this.names(tx, actor, [fresh.ownerMembershipId]));
    });
  }

  // ---- check-ins ---------------------------------------------------------------------------------

  async checkIn(
    actor: Actor,
    keyResultId: string,
    body: CheckInBody,
  ): Promise<{ checkIn: CheckInDto; keyResult: KeyResultDto }> {
    return this.run(actor, async (tx) => {
      const { k, o } = await this.loadKeyResult(tx, actor, keyResultId);
      if (!this.mayManage(actor, o) && k.ownerMembershipId !== actor.membershipId)
        throw forbidden();
      if (o.status !== 'active')
        throw conflict(GOAL_ERROR.NOT_ACTIVE, 'Check-ins are recorded on active objectives only');
      // The update comes first: it takes the row lock, so concurrent check-ins serialize.
      await tx.keyResult.updateMany({
        where: { id: keyResultId, organizationId: actor.organizationId },
        data: { currentValue: body.value, confidence: body.confidence },
      });
      const c = await tx.keyResultCheckIn.create({
        data: {
          organizationId: actor.organizationId,
          keyResultId,
          authorMembershipId: actor.membershipId,
          value: body.value,
          confidence: body.confidence,
          note: body.note ?? null,
        },
      });
      await recordChange(tx, actor, {
        operation: 'key_result.check_in',
        resourceType: 'key_result',
        resourceId: keyResultId,
        summary: { objectiveId: o.id, value: body.value, confidence: body.confidence },
        eventType: 'key_result.checked_in',
      });
      const fresh = await tx.keyResult.findFirstOrThrow({ where: { id: keyResultId } });
      const names = await this.names(tx, actor, [fresh.ownerMembershipId, actor.membershipId]);
      return {
        checkIn: {
          id: c.id,
          keyResultId,
          value: dec(num(c.value)),
          confidence: c.confidence as Confidence,
          note: c.note,
          author: {
            membershipId: actor.membershipId,
            displayName: names.get(actor.membershipId) ?? '',
          },
          createdAt: c.createdAt.toISOString(),
        },
        keyResult: this.krDto(actor, o, fresh, names),
      };
    });
  }

  async listCheckIns(actor: Actor, keyResultId: string): Promise<{ items: CheckInDto[] }> {
    return this.run(actor, async (tx) => {
      await this.loadKeyResult(tx, actor, keyResultId);
      const rows = await tx.keyResultCheckIn.findMany({
        where: { organizationId: actor.organizationId, keyResultId },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: 100,
      });
      const names = await this.names(
        tx,
        actor,
        rows.map((r) => r.authorMembershipId),
      );
      return {
        items: rows.map((c) => ({
          id: c.id,
          keyResultId,
          value: dec(num(c.value)),
          confidence: c.confidence as Confidence,
          note: c.note,
          author: {
            membershipId: c.authorMembershipId,
            displayName: names.get(c.authorMembershipId) ?? '',
          },
          createdAt: c.createdAt.toISOString(),
        })),
      };
    });
  }
}
