import { HttpException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma, Tx } from '@plan/database';
import { EngineError } from '@plan/workflow-engine';
import { ApprovalsService } from '../approvals/index.js';
import { fromEngineError } from '../approvals/approvals.errors.js';
import { formatMoney, parseMoney } from '../budgets/budgets.math.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { notFound, staleVersion } from '../organizations/errors.js';
import { ProjectsService, projectResource } from '../projects/index.js';
import type { ProjectDetailRow } from '../projects/projects.service.js';
import { CHANGE_REQUEST_RESOURCE } from './change-requests.constants.js';
import {
  approvalNotConfigured,
  notEditable,
  notSubmittable,
  notWithdrawable,
} from './change-requests.errors.js';
import type {
  CreateChangeRequestBody,
  SubmitChangeRequestBody,
  UpdateChangeRequestBody,
  WithdrawChangeRequestBody,
} from './change-requests.schemas.js';

export interface ChangeRequestDto {
  id: string;
  projectId: string;
  number: number;
  code: string;
  /** `general`, or `procedure_tailoring` (applied to the procedure when approved; `payload` holds the actions). */
  kind: string;
  payload: unknown;
  title: string;
  description: string | null;
  timeImpactDays: number;
  /** Exact decimal string in the project currency. */
  costImpact: string;
  currency: string | null;
  deliverables: string[];
  status: 'draft' | 'pending' | 'approved' | 'rejected' | 'changes_requested' | 'cancelled';
  revision: number;
  /** The approval request holding the review decision (link: /approvals/requests/:id). */
  approvalRequestId: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  appliedBudgetLineId: string | null;
  requestedBy: { membershipId: string; displayName: string };
  version: number;
  capabilities: { edit: boolean; submit: boolean; withdraw: boolean };
  createdAt: string;
  updatedAt: string;
}

export interface ChangeRequestListDto {
  items: ChangeRequestDto[];
  canManage: boolean;
  readOnly: boolean;
}

type Row = Awaited<ReturnType<Tx['changeRequest']['findFirstOrThrow']>>;

const EDITABLE = new Set(['draft', 'changes_requested']);
const WITHDRAWABLE = new Set(['draft', 'pending', 'changes_requested']);

const isTemplateNotFound = (e: NotFoundException): boolean =>
  (e.getResponse() as { code?: string }).code === 'TEMPLATE_NOT_FOUND';

/**
 * Scope-change requests (task 2.6). A request captures its effect on time, cost and deliverables and is decided
 * through the approval engine (resourceType `change_request`, see `change-requests.hook.ts`): the decision, the
 * request status and, for an approved positive cost, the planned budget line commit atomically. Creating, editing,
 * submitting and withdrawing need `project.manage_budget`; reading needs read access to the project.
 */
@Injectable()
export class ChangeRequestsService {
  constructor(
    private readonly projects: ProjectsService,
    private readonly approvals: ApprovalsService,
  ) {}

  private canManage(actor: Actor, project: ProjectDetailRow): boolean {
    try {
      authorize(actor.principal, 'project.manage_budget', projectResource(project));
      return project.status !== 'archived';
    } catch {
      return false;
    }
  }

  private async toDtos(
    tx: Tx,
    actor: Actor,
    rows: Row[],
    project: ProjectDetailRow,
  ): Promise<ChangeRequestDto[]> {
    const people = await tx.membership.findMany({
      where: {
        organizationId: actor.organizationId,
        id: { in: rows.map((r) => r.requestedByMembershipId) },
      },
      select: { id: true, user: { select: { displayName: true } } },
    });
    const name = new Map(people.map((p) => [p.id, p.user.displayName]));
    const settings = await tx.projectBudgetSettings.findFirst({
      where: { organizationId: actor.organizationId, projectId: project.id },
      select: { currency: true },
    });
    const currency = settings?.currency ?? project.currency?.trim() ?? null;
    const manage = this.canManage(actor, project);
    return rows.map((r) => ({
      id: r.id,
      projectId: r.projectId,
      number: r.number,
      code: `${project.code}-CR${r.number}`,
      kind: r.kind,
      payload: r.payload ?? null,
      title: r.title,
      description: r.description,
      timeImpactDays: r.timeImpactDays,
      costImpact: formatMoney(r.costImpact),
      currency,
      deliverables: r.deliverablesImpact,
      status: r.status,
      revision: r.revision,
      approvalRequestId: r.approvalRequestId,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      decisionNote: r.decisionNote,
      appliedBudgetLineId: r.appliedBudgetLineId,
      requestedBy: {
        membershipId: r.requestedByMembershipId,
        displayName: name.get(r.requestedByMembershipId) ?? '',
      },
      version: r.version,
      capabilities: {
        edit: manage && EDITABLE.has(r.status),
        submit: manage && EDITABLE.has(r.status),
        withdraw: manage && WITHDRAWABLE.has(r.status),
      },
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async list(actor: Actor, projectId: string): Promise<ChangeRequestListDto> {
    return this.projects.run(actor, async (tx) => {
      const project = await this.projects.loadReadable(tx, actor, projectId);
      const rows = await tx.changeRequest.findMany({
        where: { organizationId: actor.organizationId, projectId },
        orderBy: [{ number: 'desc' }],
      });
      return {
        items: await this.toDtos(tx, actor, rows, project),
        canManage: this.canManage(actor, project),
        readOnly: project.status === 'archived',
      };
    });
  }

  async get(actor: Actor, id: string): Promise<ChangeRequestDto> {
    return this.projects.run(actor, async (tx) => {
      const row = await this.row(tx, actor, id);
      const project = await this.projects.loadReadable(tx, actor, row.projectId);
      return (await this.toDtos(tx, actor, [row], project))[0] as ChangeRequestDto;
    });
  }

  private async row(tx: Tx, actor: Actor, id: string): Promise<Row> {
    const row = await tx.changeRequest.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!row) throw notFound('Change request');
    return row;
  }

  async create(
    actor: Actor,
    projectId: string,
    body: CreateChangeRequestBody,
  ): Promise<ChangeRequestDto> {
    return this.projects.run(actor, async (tx) => {
      const project = await this.projects.loadWritable(
        tx,
        actor,
        projectId,
        'project.manage_budget',
      );
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan:change-requests:${projectId}`}, 0))`;
      const last = await tx.changeRequest.aggregate({
        where: { organizationId: actor.organizationId, projectId },
        _max: { number: true },
      });
      const created = await tx.changeRequest.create({
        data: {
          organizationId: actor.organizationId,
          projectId,
          number: (last._max.number ?? 0) + 1,
          title: body.title,
          description: body.description ?? null,
          timeImpactDays: body.timeImpactDays,
          costImpact: parseMoney(body.costImpact),
          deliverablesImpact: body.deliverables,
          requestedByMembershipId: actor.membershipId,
        },
      });
      await recordChange(tx, actor, {
        operation: 'change_request.create',
        resourceType: 'change_request',
        resourceId: created.id,
        summary: {
          projectId,
          title: created.title,
          timeImpactDays: created.timeImpactDays,
          costImpact: formatMoney(created.costImpact),
        },
        eventType: 'change_request.created',
      });
      if (body.submit) {
        await this.submitInTx(tx, actor, created.id, body.templateKey);
      }
      const fresh = await this.row(tx, actor, created.id);
      return (await this.toDtos(tx, actor, [fresh], project))[0] as ChangeRequestDto;
    });
  }

  /**
   * Creates and submits a change request of a special kind for another module (procedure tailoring), inside the
   * caller's transaction. The caller has already authorized the actor and validated the payload; the request goes
   * through the organization's change-request approval template like any other, and the kind's registered applier
   * runs when it is approved.
   */
  async createTrusted(
    tx: Tx,
    actor: Actor,
    projectId: string,
    input: { kind: string; title: string; description: string; payload: Prisma.InputJsonValue },
  ): Promise<{ id: string; status: string; approvalRequestId: string | null }> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan:change-requests:${projectId}`}, 0))`;
    const last = await tx.changeRequest.aggregate({
      where: { organizationId: actor.organizationId, projectId },
      _max: { number: true },
    });
    const created = await tx.changeRequest.create({
      data: {
        organizationId: actor.organizationId,
        projectId,
        number: (last._max.number ?? 0) + 1,
        kind: input.kind,
        payload: input.payload,
        title: input.title,
        description: input.description,
        timeImpactDays: 0,
        costImpact: parseMoney('0'),
        deliverablesImpact: [],
        requestedByMembershipId: actor.membershipId,
      },
    });
    await recordChange(tx, actor, {
      operation: 'change_request.create',
      resourceType: 'change_request',
      resourceId: created.id,
      summary: { projectId, title: created.title, kind: input.kind },
      eventType: 'change_request.created',
    });
    await this.submitInTx(tx, actor, created.id, undefined);
    const fresh = await this.row(tx, actor, created.id);
    return { id: fresh.id, status: fresh.status, approvalRequestId: fresh.approvalRequestId };
  }

  async update(actor: Actor, id: string, body: UpdateChangeRequestBody): Promise<ChangeRequestDto> {
    return this.projects.run(actor, async (tx) => {
      const current = await this.row(tx, actor, id);
      const project = await this.projects.loadWritable(
        tx,
        actor,
        current.projectId,
        'project.manage_budget',
      );
      if (!EDITABLE.has(current.status)) throw notEditable(current.status);
      const res = await tx.changeRequest.updateMany({
        where: {
          id,
          organizationId: actor.organizationId,
          version: body.expectedVersion,
          status: { in: ['draft', 'changes_requested'] },
        },
        data: {
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.timeImpactDays !== undefined ? { timeImpactDays: body.timeImpactDays } : {}),
          ...(body.costImpact !== undefined ? { costImpact: parseMoney(body.costImpact) } : {}),
          ...(body.deliverables !== undefined ? { deliverablesImpact: body.deliverables } : {}),
          // New content = new revision: an old approval request can never release it.
          revision: { increment: 1 },
        },
      });
      if (res.count !== 1) {
        const again = await this.row(tx, actor, id);
        if (!EDITABLE.has(again.status)) throw notEditable(again.status);
        throw staleVersion('Change request');
      }
      await recordChange(tx, actor, {
        operation: 'change_request.update',
        resourceType: 'change_request',
        resourceId: id,
        summary: {
          projectId: current.projectId,
          changed: Object.keys(body).filter((k) => k !== 'expectedVersion'),
        },
      });
      const fresh = await this.row(tx, actor, id);
      return (await this.toDtos(tx, actor, [fresh], project))[0] as ChangeRequestDto;
    });
  }

  /** Marks the request pending, submits it to the approval engine and links the approval request. */
  private async submitInTx(
    tx: Tx,
    actor: Actor,
    id: string,
    templateKey: string | undefined,
    expectedVersion?: number,
  ): Promise<void> {
    const cr = await this.row(tx, actor, id);
    if (!EDITABLE.has(cr.status)) throw notSubmittable(cr.status);
    if (expectedVersion !== undefined && cr.version !== expectedVersion) {
      throw staleVersion('Change request');
    }
    const marked = await tx.changeRequest.updateMany({
      where: {
        id,
        organizationId: actor.organizationId,
        version: cr.version,
        status: { in: ['draft', 'changes_requested'] },
      },
      data: { status: 'pending', approvalRequestId: null, decidedAt: null, decisionNote: null },
    });
    if (marked.count !== 1) throw staleVersion('Change request');
    let requestId: string;
    try {
      requestId = await this.approvals.submitInTx(tx, actor, {
        resourceType: CHANGE_REQUEST_RESOURCE,
        resourceId: id,
        resourceRevision: cr.revision,
        ...(templateKey ? { templateKey } : {}),
        data: {
          costImpact: cr.costImpact.toFixed(2),
          timeImpactDays: cr.timeImpactDays,
          title: cr.title,
        },
      });
    } catch (e) {
      if (e instanceof NotFoundException && isTemplateNotFound(e)) throw approvalNotConfigured();
      if (e instanceof HttpException) throw e;
      throw e instanceof EngineError ? fromEngineError(e) : e;
    }
    // Still pending (not decided inside the submission): remember which request holds the decision.
    await tx.changeRequest.updateMany({
      where: {
        id,
        organizationId: actor.organizationId,
        status: 'pending',
        approvalRequestId: null,
      },
      data: { approvalRequestId: requestId },
    });
    await recordChange(tx, actor, {
      operation: 'change_request.submit',
      resourceType: 'change_request',
      resourceId: id,
      summary: { projectId: cr.projectId, approvalRequestId: requestId, revision: cr.revision },
      eventType: 'change_request.submitted',
    });
  }

  async submit(actor: Actor, id: string, body: SubmitChangeRequestBody): Promise<ChangeRequestDto> {
    return this.projects.run(actor, async (tx) => {
      const current = await this.row(tx, actor, id);
      const project = await this.projects.loadWritable(
        tx,
        actor,
        current.projectId,
        'project.manage_budget',
      );
      await this.submitInTx(tx, actor, id, body.templateKey, body.expectedVersion);
      const fresh = await this.row(tx, actor, id);
      return (await this.toDtos(tx, actor, [fresh], project))[0] as ChangeRequestDto;
    });
  }

  /** Withdraws a request. A pending one is cancelled in the approval engine (its hook marks the request cancelled). */
  async withdraw(
    actor: Actor,
    id: string,
    body: WithdrawChangeRequestBody,
  ): Promise<ChangeRequestDto> {
    return this.projects.run(actor, async (tx) => {
      const current = await this.row(tx, actor, id);
      const project = await this.projects.loadWritable(
        tx,
        actor,
        current.projectId,
        'project.manage_budget',
      );
      if (!WITHDRAWABLE.has(current.status)) throw notWithdrawable(current.status);
      if (current.version !== body.expectedVersion) throw staleVersion('Change request');
      if (current.status === 'pending' && current.approvalRequestId) {
        await this.approvals.cancelInTx(tx, actor, current.approvalRequestId, body.reason ?? null);
      } else {
        await tx.changeRequest.updateMany({
          where: { id, organizationId: actor.organizationId, version: current.version },
          data: { status: 'cancelled', decidedAt: new Date(), decisionNote: body.reason ?? null },
        });
      }
      await recordChange(tx, actor, {
        operation: 'change_request.withdraw',
        resourceType: 'change_request',
        resourceId: id,
        summary: { projectId: current.projectId, reason: body.reason ?? null },
      });
      const fresh = await this.row(tx, actor, id);
      return (await this.toDtos(tx, actor, [fresh], project))[0] as ChangeRequestDto;
    });
  }

  /** Read model for dashboards (task 2.13): change requests waiting for a decision, per project. */
  async pendingCounts(
    tx: Tx,
    organizationId: string,
    projectIds: string[],
  ): Promise<{ projectId: string; pending: number }[]> {
    const rows = await tx.changeRequest.groupBy({
      by: ['projectId'],
      where: { organizationId, projectId: { in: projectIds }, status: 'pending' },
      _count: { _all: true },
    });
    const by = new Map(rows.map((r) => [r.projectId, r._count._all]));
    return projectIds.map((projectId) => ({ projectId, pending: by.get(projectId) ?? 0 }));
  }
}
