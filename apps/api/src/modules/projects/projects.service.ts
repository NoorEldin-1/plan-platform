import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type Prisma, type PrismaClient, type Tx } from '@plan/database';
import { isActiveOwner, type Permission } from '@plan/permissions';
import {
  BUILTIN_TEMPLATES,
  availableTransitions,
  canTransition,
  deliveryBlockers,
  procedureDefinition,
  expandTemplate,
  permissionForTransition,
  templateDefinition,
  type CreateProjectInput,
  type ExpandedPlan,
  type ProjectListQuery,
  type TransitionProjectInput,
  type UpdateProjectInput,
} from '@plan/validation';
import { projectTaskProgress } from '../tasks/tasks.progress.js';
import { afterCommit, flushAfterCommit } from '../../database/after-commit.js';
import { DB } from '../../database/database.module.js';
import { RealtimeService } from '../../realtime/realtime.service.js';
import { ProjectCloseHooks } from './project-close.hooks.js';
import { ProjectCreateHooks } from './project-create.hooks.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { forbidden, notFound, staleVersion } from '../organizations/errors.js';
import {
  afterCursor,
  decodeCursor,
  encodeCursor,
  ORDER,
  toPage,
  type Page,
} from '../organizations/pagination.js';
import {
  canLeadProject,
  canReadProject,
  placementResource,
  projectResource,
  type ProjectAccessRow,
} from './projects.access.js';
import {
  PROJECT_LIST_INCLUDE,
  day,
  toDetailDto,
  toProjectDto,
  type ProjectDetailDto,
  type ProjectDto,
} from './projects.dto.js';
import {
  codeTaken,
  gatesNotMet,
  illegalTransition,
  invalidField,
  isArchivedViolation,
  isUniqueViolation,
  projectArchived,
  referenceInvalid,
} from './projects.errors.js';

const DETAIL_INCLUDE = {
  ...PROJECT_LIST_INCLUDE,
  members: { include: { membership: { include: { user: true } } } },
  phases: true,
  milestones: true,
  deliverables: true,
} as const;

export type ProjectDetailRow = Prisma.ProjectGetPayload<{ include: typeof DETAIL_INCLUDE }>;

/** Changing the project itself is for its owner, its managers and the organization owners only. */
const LEAD_ONLY: readonly Permission[] = [
  'project.update',
  'project.archive',
  'project.deliver',
  'project.manage_members',
  'file.delete',
];

/** Changing one of these can take the project away from somebody who reads it. */
const READ_ACCESS_FIELDS: ReadonlySet<string> = new Set([
  'visibility',
  'workspaceId',
  'departmentId',
]);

const SCAN_BATCH = 100;
const SCAN_MAX_BATCHES = 20;

/**
 * Projects core (task 2.1). Every method runs in the caller's tenant transaction (RLS) and re-checks
 * authorization against the project's own ancestry (workspace > department > project).
 *
 * Interfaces for other tasks: `loadReadable` / `loadWritable` resolve a project id to a row the caller may
 * see / change (404 / 403 / 409 PROJECT_ARCHIVED otherwise); the database function
 * `plan_assert_project_writable(org, project)` is the matching trigger-level guard for new project-owned tables.
 */
@Injectable()
export class ProjectsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly createHooks: ProjectCreateHooks,
    private readonly closeHooks: ProjectCloseHooks,
    private readonly realtime: RealtimeService,
  ) {}

  /** Runs `fn` in the tenant transaction and turns the archive trigger's error into the API error. */
  async run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      let last: Tx | undefined;
      const result = await withTenant(
        actor.organizationId,
        actor.userId,
        (tx) => {
          last = tx;
          return fn(tx);
        },
        { db: this.db },
      );
      await flushAfterCommit(last); // only a committed transaction gets here
      return result;
    } catch (e) {
      if (isArchivedViolation(e)) throw projectArchived();
      throw e;
    }
  }

  /** 404 when the project does not exist, belongs to another organization, or the caller may not see it. */
  async loadReadable(tx: Tx, actor: Actor, id: string): Promise<ProjectDetailRow> {
    const row = await tx.project.findFirst({
      where: { id, organizationId: actor.organizationId },
      include: DETAIL_INCLUDE,
    });
    if (!row) throw notFound('Project');
    const isMember = row.members.some((m) => m.membershipId === actor.membershipId);
    if (!canReadProject(actor.principal, row, isMember)) throw notFound('Project');
    return row;
  }

  /**
   * Readable (404), then `permission` on the project (403), then not archived (409 unless allowed). `anyMember`: work
   * inside the project (risks, starting plan), open to everyone in it whose role has the permission.
   */
  async loadWritable(
    tx: Tx,
    actor: Actor,
    id: string,
    permission: Permission,
    options: { allowArchived?: boolean; anyMember?: boolean } = {},
  ): Promise<ProjectDetailRow> {
    const row = await this.loadReadable(tx, actor, id);
    if (options.anyMember) authorize(actor.principal, permission, projectResource(row));
    else this.authorizeOn(actor, permission, row);
    if (row.status === 'archived' && !options.allowArchived) throw projectArchived();
    return row;
  }

  /** 403 unless the caller holds `permission` on the project (as one of its leads, for the lead-only ones). */
  private authorizeOn(actor: Actor, permission: Permission, row: ProjectAccessRow): void {
    if (LEAD_ONLY.includes(permission)) {
      if (!canLeadProject(actor.principal, permission, row)) throw forbidden();
    } else authorize(actor.principal, permission, projectResource(row));
  }

  // ---- reads -------------------------------------------------------------------------------------

  async list(actor: Actor, query: ProjectListQuery): Promise<Page<ProjectDto>> {
    const cursor = decodeCursor(query.cursor);
    return this.run(actor, async (tx) => {
      const where = (
        after: { createdAt: Date; id: string } | undefined,
      ): Prisma.ProjectWhereInput => ({
        organizationId: actor.organizationId,
        deletedAt: null,
        ...(query.status === 'all'
          ? {}
          : query.status
            ? { status: query.status }
            : { status: { not: 'archived' as const } }),
        ...(query.ownerMembershipId ? { ownerMembershipId: query.ownerMembershipId } : {}),
        ...(query.departmentId ? { departmentId: query.departmentId } : {}),
        ...(query.q
          ? {
              OR: [
                { title: { contains: query.q, mode: 'insensitive' as const } },
                { titleAr: { contains: query.q, mode: 'insensitive' as const } },
                { code: { contains: query.q, mode: 'insensitive' as const } },
                { clientReference: { contains: query.q, mode: 'insensitive' as const } },
              ],
            }
          : {}),
        ...afterCursor(after),
      });

      // Visibility depends on grants + membership, so rows are filtered after the read; scan in batches until
      // a full page (plus one, to know whether more follows) has been collected.
      const visible: Awaited<ReturnType<typeof this.listBatch>> = [];
      let scanned = cursor;
      let exhausted = false;
      for (let i = 0; i < SCAN_MAX_BATCHES && visible.length <= query.limit && !exhausted; i++) {
        const rows = await this.listBatch(tx, actor, where(scanned));
        for (const row of rows) {
          scanned = { createdAt: row.createdAt, id: row.id };
          const isMember = row.members.length > 0;
          if (canReadProject(actor.principal, row, isMember)) visible.push(row);
          if (visible.length > query.limit) break;
        }
        exhausted = rows.length < SCAN_BATCH;
      }
      const page = toPage(visible, query.limit);
      const stoppedEarly = visible.length <= query.limit && !exhausted;
      return {
        items: page.items.map((r) => toProjectDto(r, actor.principal)),
        nextCursor: page.nextCursor ?? (stoppedEarly && scanned ? encodeCursor(scanned) : null),
      };
    });
  }

  /** Ids of every project the caller may read (archived ones too, deleted ones not). */
  async readableIds(tx: Tx, actor: Actor): Promise<string[]> {
    const rows = await tx.project.findMany({
      where: { organizationId: actor.organizationId, deletedAt: null },
      include: {
        ...PROJECT_LIST_INCLUDE,
        members: { where: { membershipId: actor.membershipId }, select: { id: true } },
      },
    });
    return rows
      .filter((r) => canReadProject(actor.principal, r, r.members.length > 0))
      .map((r) => r.id);
  }

  private listBatch(tx: Tx, actor: Actor, where: Prisma.ProjectWhereInput) {
    return tx.project.findMany({
      where,
      orderBy: ORDER,
      take: SCAN_BATCH,
      include: {
        ...PROJECT_LIST_INCLUDE,
        members: { where: { membershipId: actor.membershipId }, select: { id: true } },
      },
    });
  }

  async get(actor: Actor, id: string): Promise<ProjectDetailDto> {
    return this.run(actor, async (tx) => this.detail(tx, actor, id));
  }

  // ---- create ------------------------------------------------------------------------------------

  async create(actor: Actor, input: CreateProjectInput): Promise<ProjectDetailDto> {
    authorize(
      actor.principal,
      'project.create',
      placementResource(actor.organizationId, input.workspaceId, input.departmentId),
    );
    try {
      return await this.run(actor, async (tx) => {
        await this.assertPlacement(tx, actor, input.workspaceId, input.departmentId);
        const memberIds = [
          input.ownerMembershipId,
          ...(input.members ?? []).map((m) => m.membershipId),
        ];
        await this.assertActiveMembers(tx, actor, memberIds, input.ownerMembershipId);
        const plan = await this.resolvePlan(tx, actor, input);

        const taken = await tx.project.findFirst({
          where: { organizationId: actor.organizationId, code: input.code },
          select: { id: true },
        });
        if (taken) throw codeTaken(input.code);

        const created = await tx.project.create({
          data: {
            organizationId: actor.organizationId,
            code: input.code,
            title: input.title,
            titleAr: input.titleAr ?? null,
            ownerMembershipId: input.ownerMembershipId,
            workspaceId: input.workspaceId ?? null,
            departmentId: input.departmentId ?? null,
            clientReference: input.clientReference ?? null,
            objective: input.objective ?? null,
            scope: input.scope ?? null,
            startDate: new Date(input.startDate),
            targetDate: new Date(input.targetDate),
            visibility: input.visibility,
            budget: input.budget ?? null,
            currency: input.currency ?? null,
            createdFromTemplate: input.templateKey ?? input.templateId ?? null,
            createdByMembershipId: actor.membershipId,
          },
        });

        const org = actor.organizationId;
        const others = (input.members ?? []).filter(
          (m) => m.membershipId !== input.ownerMembershipId,
        );
        // Whoever creates a project for somebody else stays on it (only organization owners see projects from outside).
        if (
          actor.membershipId !== input.ownerMembershipId &&
          !isActiveOwner(actor.principal) &&
          !others.some((m) => m.membershipId === actor.membershipId)
        )
          others.push({ membershipId: actor.membershipId, role: 'manager' });
        await tx.projectMember.createMany({
          data: [
            {
              organizationId: org,
              projectId: created.id,
              membershipId: input.ownerMembershipId,
              role: 'manager' as const,
            },
            ...others.map((m) => ({
              organizationId: org,
              projectId: created.id,
              membershipId: m.membershipId,
              role: m.role,
            })),
          ],
        });
        const phases = await Promise.all(
          plan.phases.map((p, position) =>
            tx.projectPhase.create({
              data: {
                organizationId: org,
                projectId: created.id,
                name: p.name,
                nameAr: p.nameAr ?? null,
                position,
              },
            }),
          ),
        );
        for (const m of plan.milestones) {
          await tx.milestone.create({
            data: {
              organizationId: org,
              projectId: created.id,
              phaseId: m.phaseIndex !== undefined ? (phases[m.phaseIndex]?.id ?? null) : null,
              name: m.name,
              nameAr: m.nameAr ?? null,
              dueDate: new Date(m.dueDate),
            },
          });
        }
        if (plan.deliverables.length) {
          await tx.deliverable.createMany({
            data: plan.deliverables.map((d) => ({
              organizationId: org,
              projectId: created.id,
              name: d.name,
              nameAr: d.nameAr ?? null,
              required: d.required,
            })),
          });
        }

        if (input.procedure) {
          await this.createHooks.applyProcedure(tx, actor, created, input.procedure);
        }

        await recordChange(tx, actor, {
          operation: 'project.create',
          resourceType: 'project',
          resourceId: created.id,
          summary: {
            after: {
              code: created.code,
              title: created.title,
              ownerMembershipId: created.ownerMembershipId,
              departmentId: created.departmentId,
              visibility: created.visibility,
              template: created.createdFromTemplate,
              phases: plan.phases.length,
              milestones: plan.milestones.length,
              deliverables: plan.deliverables.length,
              procedureTemplateId: input.procedure?.templateId ?? null,
            },
          },
          eventType: 'project.created',
        });
        return this.detail(tx, actor, created.id);
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw codeTaken(input.code);
      throw e;
    }
  }

  private async resolvePlan(
    tx: Tx,
    actor: Actor,
    input: CreateProjectInput,
  ): Promise<ExpandedPlan> {
    let fromTemplate: ExpandedPlan = { phases: [], milestones: [], deliverables: [] };
    if (input.templateKey !== undefined) {
      const t = BUILTIN_TEMPLATES.find((b) => b.key === input.templateKey);
      if (!t) throw referenceInvalid('templateKey', 'Unknown template');
      fromTemplate = expandTemplate(t.definition, input.startDate, input.targetDate);
    } else if (input.templateId !== undefined) {
      const row = await tx.projectTemplate.findFirst({
        where: { id: input.templateId, organizationId: actor.organizationId },
      });
      if (!row) throw referenceInvalid('templateId', 'The template does not exist');
      const parsed = templateDefinition.safeParse(row.definition);
      if (!parsed.success)
        throw referenceInvalid('templateId', 'The template definition is damaged');
      fromTemplate = expandTemplate(parsed.data, input.startDate, input.targetDate);
    }
    return {
      phases: input.phases ?? fromTemplate.phases,
      milestones: input.milestones ?? fromTemplate.milestones,
      deliverables: input.deliverables ?? fromTemplate.deliverables,
    };
  }

  private async assertPlacement(
    tx: Tx,
    actor: Actor,
    workspaceId: string | null | undefined,
    departmentId: string | null | undefined,
  ): Promise<void> {
    if (workspaceId) {
      const ws = await tx.workspace.findFirst({
        where: { id: workspaceId, organizationId: actor.organizationId, status: 'active' },
        select: { id: true },
      });
      if (!ws) throw referenceInvalid('workspaceId', 'The workspace does not exist');
    }
    if (departmentId) {
      const d = await tx.department.findFirst({
        where: { id: departmentId, organizationId: actor.organizationId },
        select: { id: true },
      });
      if (!d) throw referenceInvalid('departmentId', 'The department does not exist');
    }
  }

  /** Every listed membership must be an ACTIVE member of this organization (foreign ids look like missing ones). */
  async assertActiveMembers(
    tx: Tx,
    actor: Actor,
    ids: readonly string[],
    ownerId?: string,
  ): Promise<void> {
    const unique = [...new Set(ids)];
    const found = await tx.membership.findMany({
      where: { id: { in: unique }, organizationId: actor.organizationId, status: 'active' },
      select: { id: true },
    });
    const have = new Set(found.map((m) => m.id));
    for (const id of unique) {
      if (!have.has(id)) {
        throw referenceInvalid(
          id === ownerId ? 'ownerMembershipId' : 'members',
          id === ownerId
            ? 'The owner must be an active member'
            : 'Every project member must be an active member',
        );
      }
    }
  }

  // ---- update ------------------------------------------------------------------------------------

  async update(actor: Actor, id: string, input: UpdateProjectInput): Promise<ProjectDetailDto> {
    return this.run(actor, async (tx) => {
      const before = await this.loadWritable(tx, actor, id, 'project.update');
      const newOwner =
        input.ownerMembershipId !== undefined &&
        input.ownerMembershipId !== before.ownerMembershipId
          ? input.ownerMembershipId
          : undefined;
      if (newOwner) {
        this.authorizeOn(actor, 'project.manage_members', before);
        await this.assertActiveMembers(tx, actor, [newOwner], newOwner);
      }
      if (before.version !== input.expectedVersion) throw staleVersion('Project');

      const startDate = input.startDate ?? day(before.startDate);
      const targetDate = input.targetDate ?? day(before.targetDate);
      if (targetDate < startDate) {
        throw invalidField('targetDate', 'target date must be on or after the start date');
      }
      const budget =
        input.budget !== undefined ? input.budget : (before.budget?.toFixed(2) ?? null);
      const currency = input.currency !== undefined ? input.currency : before.currency;
      if ((budget === null) !== (currency === null)) {
        throw invalidField('currency', 'budget and currency must be set (or cleared) together');
      }
      await this.assertPlacement(
        tx,
        actor,
        input.workspaceId !== before.workspaceId ? input.workspaceId : undefined,
        input.departmentId !== before.departmentId ? input.departmentId : undefined,
      );

      const { expectedVersion, ...changes } = input;
      const data: Prisma.ProjectUncheckedUpdateManyInput = {
        ...(changes.title !== undefined ? { title: changes.title } : {}),
        ...(changes.titleAr !== undefined ? { titleAr: changes.titleAr } : {}),
        ...(newOwner ? { ownerMembershipId: newOwner } : {}),
        ...(changes.workspaceId !== undefined ? { workspaceId: changes.workspaceId } : {}),
        ...(changes.departmentId !== undefined ? { departmentId: changes.departmentId } : {}),
        ...(changes.clientReference !== undefined
          ? { clientReference: changes.clientReference }
          : {}),
        ...(changes.objective !== undefined ? { objective: changes.objective } : {}),
        ...(changes.scope !== undefined ? { scope: changes.scope } : {}),
        ...(changes.startDate !== undefined ? { startDate: new Date(changes.startDate) } : {}),
        ...(changes.targetDate !== undefined ? { targetDate: new Date(changes.targetDate) } : {}),
        ...(changes.visibility !== undefined ? { visibility: changes.visibility } : {}),
        ...(changes.budget !== undefined ? { budget: changes.budget } : {}),
        ...(changes.currency !== undefined ? { currency: changes.currency } : {}),
      };
      const result = await tx.project.updateMany({
        where: {
          id,
          organizationId: actor.organizationId,
          version: expectedVersion,
          status: before.status,
        },
        data: { ...data, version: { increment: 1 }, updatedAt: new Date() },
      });
      if (result.count === 0) throw staleVersion('Project');
      // The owner is always on the team as a manager; the previous owner stays on it.
      if (newOwner) {
        await tx.projectMember.upsert({
          where: {
            organizationId_projectId_membershipId: {
              organizationId: actor.organizationId,
              projectId: id,
              membershipId: newOwner,
            },
          },
          create: {
            organizationId: actor.organizationId,
            projectId: id,
            membershipId: newOwner,
            role: 'manager',
          },
          update: { role: 'manager' },
        });
      }

      const changed = Object.keys(changes).filter(
        (k) => (changes as Record<string, unknown>)[k] !== undefined,
      );
      await recordChange(tx, actor, {
        operation: 'project.update',
        resourceType: 'project',
        resourceId: id,
        summary: {
          fields: changed,
          before: Object.fromEntries(
            changed.map((k) => [k, serial((before as Record<string, unknown>)[k])]),
          ),
          after: Object.fromEntries(
            changed.map((k) => [k, serial((changes as Record<string, unknown>)[k])]),
          ),
        } as Prisma.InputJsonValue,
        eventType: 'project.updated',
      });
      // Who may read the project can have changed: open tabs stop listening now, not at the next periodic check.
      if (changed.some((k) => READ_ACCESS_FIELDS.has(k)))
        afterCommit(tx, () => this.realtime.revalidateOrganization(actor.organizationId));
      return this.detail(tx, actor, id);
    });
  }

  // ---- lifecycle ---------------------------------------------------------------------------------

  async transition(
    actor: Actor,
    id: string,
    input: TransitionProjectInput,
  ): Promise<ProjectDetailDto> {
    return this.run(actor, async (tx) => {
      const before = await this.loadReadable(tx, actor, id);
      const from = before.status;
      const to = input.to;
      this.authorizeOn(actor, permissionForTransition(from, to), before);
      if (input.expectedVersion !== undefined && input.expectedVersion !== before.version) {
        throw staleVersion('Project');
      }
      if (!canTransition(from, to)) throw illegalTransition(from, to, availableTransitions(from));
      if (to === 'delivered') {
        const [requiredPending, optionalPending] = await Promise.all([
          tx.deliverable.count({
            where: {
              projectId: id,
              organizationId: actor.organizationId,
              required: true,
              status: 'pending',
            },
          }),
          tx.deliverable.count({
            where: {
              projectId: id,
              organizationId: actor.organizationId,
              required: false,
              status: 'pending',
            },
          }),
        ]);
        const blockers = deliveryBlockers({
          requiredPending,
          optionalPending,
          ...(await this.openProcedure(tx, actor.organizationId, before)),
        });
        if (blockers.length) throw gatesNotMet(blockers);
      }
      // While the project is still writable: what its requests wait for can be put back.
      if (to === 'archived') await this.closeHooks.close(tx, actor, id, 'project archived');
      const result = await tx.project.updateMany({
        where: { id, organizationId: actor.organizationId, status: from, version: before.version },
        data: {
          status: to,
          archivedAt: to === 'archived' ? new Date() : null,
          version: { increment: 1 },
          updatedAt: new Date(),
        },
      });
      if (result.count === 0) throw staleVersion('Project');
      await recordChange(tx, actor, {
        operation: `project.${to === 'archived' ? 'archive' : from === 'archived' ? 'restore' : 'transition'}`,
        resourceType: 'project',
        resourceId: id,
        summary: {
          before: { status: from },
          after: { status: to },
          ...(input.reason ? { reason: input.reason } : {}),
        },
        eventType: 'project.status_changed',
        payload: {
          from,
          to,
          actorMembershipId: actor.membershipId,
          ...(input.reason ? { reason: input.reason } : {}),
        },
      });
      if (from === 'archived') await this.closeHooks.restore(tx, actor, id);
      return this.detail(tx, actor, id);
    });
  }

  /**
   * Deletes a project: it is archived and hidden from everyone, with its tasks and files. The records stay in the
   * database for the audit trail; its code is not reused.
   */
  async remove(actor: Actor, id: string): Promise<void> {
    await this.run(actor, async (tx) => {
      const before = await this.loadWritable(tx, actor, id, 'project.archive', {
        allowArchived: true,
      });
      // An archived project is read-only: its requests end after it is marked deleted (the hooks then move nothing).
      const archived = before.status === 'archived';
      if (!archived) await this.closeHooks.close(tx, actor, id, 'project deleted');
      const now = new Date();
      const result = await tx.project.updateMany({
        where: { id, organizationId: actor.organizationId, version: before.version },
        data: {
          status: 'archived',
          archivedAt: before.archivedAt ?? now,
          deletedAt: now,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      if (result.count === 0) throw staleVersion('Project');
      if (archived) await this.closeHooks.close(tx, actor, id, 'project deleted');
      await recordChange(tx, actor, {
        operation: 'project.delete',
        resourceType: 'project',
        resourceId: id,
        summary: { before: { code: before.code, title: before.title, status: before.status } },
        eventType: 'project.deleted',
      });
    });
  }

  /** Gates not approved and required stages not finished, of a project that follows a procedure ([] otherwise). */
  private async openProcedure(
    tx: Tx,
    org: string,
    project: { id: string; procedureTemplateVersionId: string | null },
  ): Promise<{ pendingGates: string[]; openRequiredStages: string[] }> {
    if (!project.procedureTemplateVersionId) return { pendingGates: [], openRequiredStages: [] };
    const [rows, version] = await Promise.all([
      tx.projectStage.findMany({
        where: { organizationId: org, projectId: project.id },
        orderBy: { position: 'asc' },
        select: { code: true, kind: true, status: true },
      }),
      tx.procedureTemplateVersion.findFirst({
        where: { organizationId: org, id: project.procedureTemplateVersionId },
        select: { definition: true },
      }),
    ]);
    const required = new Set(
      version
        ? procedureDefinition
            .parse(version.definition)
            .stages.filter((s) => s.required)
            .map((s) => s.code)
        : [],
    );
    return {
      pendingGates: rows
        .filter((r) => r.kind === 'gate' && r.status !== 'approved')
        .map((r) => r.code),
      openRequiredStages: rows
        .filter(
          (r) =>
            r.kind === 'stage' &&
            required.has(r.code) &&
            r.status !== 'done' &&
            r.status !== 'merged',
        )
        .map((r) => r.code),
    };
  }

  /** Detail DTO for a project the caller may read (used by the item endpoints after a change). */
  async detail(tx: Tx, actor: Actor, id: string): Promise<ProjectDetailDto> {
    const row = await this.loadReadable(tx, actor, id);
    const dto = toDetailDto(row, actor.principal);
    return {
      ...dto,
      deliveryBlockers: [
        ...dto.deliveryBlockers,
        ...deliveryBlockers({
          requiredPending: 0,
          optionalPending: 0,
          ...(await this.openProcedure(tx, row.organizationId, row)),
        }),
      ],
      // Progress follows the tasks (task 2.2): completed leaf tasks / eligible leaf tasks.
      progress: await projectTaskProgress(tx, row.organizationId, row.id),
    };
  }
}

/** JSON-safe value for audit summaries (dates and decimals become strings). */
function serial(v: unknown): Prisma.InputJsonValue | null {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object' && v !== null && 'toFixed' in v)
    return (v as { toFixed(n: number): string }).toFixed(2);
  return v as Prisma.InputJsonValue;
}

export type { ProjectAccessRow };
