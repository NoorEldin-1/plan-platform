import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, PrismaClient, Tx } from '@plan/database';
import { can, orgResource } from '@plan/permissions';
import { excludedFromData } from '@plan/workflow-engine';
import { missingForDone, type DecideGateInput, type LinkOutputInput } from '@plan/validation';
import { DB } from '../../database/database.module.js';
import { ApprovalsService } from '../approvals/index.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange, recordDenied } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { forbidden, notFound } from '../organizations/errors.js';
import { ProjectsService, canLeadProject, projectResource } from '../projects/index.js';
import { featureDisabled } from '../tenant-settings/require-feature.js';
import { FeatureFlagsService } from '../tenant-settings/feature-flags.service.js';
import {
  GATE_RESOURCE,
  GATE_TEMPLATE_KEY,
  blockedBy,
  gateCompleters,
  gateRevision,
  gatesBefore,
  loadStages,
  lockGateRequests,
  lockStages,
  projectDefinition,
  readyGates,
  statusMap,
  type StageRow,
} from './engine.js';
import {
  gateSelfApproval,
  invalidState,
  stageDone,
  stageLocked,
  stageNotOwner,
  stageNotReady,
} from './procedures.errors.js';
import { ProgressService, type ProcedureProgressDto } from './progress.service.js';

export interface StageCriterionDto {
  key: string;
  text: string;
  textAr: string;
  checked: boolean;
  checkedAt: string | null;
}

export interface StageOutputDto {
  key: string;
  name: string;
  nameAr: string;
  required: boolean;
  linkKind: string | null;
  url: string | null;
  knowledgeDocumentId: string | null;
  fileId: string | null;
  /** The title of the linked knowledge page or the name of the linked file. */
  linkTitle: string | null;
  linkedAt: string | null;
}

export interface StageDto {
  id: string;
  code: string;
  kind: 'stage' | 'gate';
  phaseId: string;
  name: string;
  nameAr: string;
  position: number;
  weight: number;
  ownerRole: string;
  assigneeMembershipId: string | null;
  status: string;
  approvalMode: string | null;
  approvalRequestId: string | null;
  mergedIntoCode: string | null;
  reopenReason: string | null;
  rejectionReason: string | null;
  startedAt: string | null;
  completedAt: string | null;
  completedByMembershipId: string | null;
  missing: string[];
  blockedBy: string | null;
  /** The caller may work on this stage (its owner role holder or assignee, or a project manager). */
  canAct: boolean;
  /** Gates: the caller may approve it or send it back now (an approver, or the project's owner / a manager). */
  canDecide: boolean;
  /** Gates: it waits for approval and the caller finished work in its phase, so somebody else must decide. */
  waitingForOther: boolean;
  /** Gates: it waits and nobody is asked; an owner or project manager who did no work in the phase may decide. */
  noApprover: boolean;
  /** Gates: the caller may open the approval request itself. */
  canOpenApproval: boolean;
  criteria: StageCriterionDto[];
  outputs: StageOutputDto[];
}

export interface ProjectProcedureDto {
  projectId: string;
  primaryCode: string | null;
  hybridCodes: string[];
  phases: { id: string; name: string; nameAr: string | null; position: number }[];
  stages: StageDto[];
  roles: { role: string; membershipId: string | null; teamId: string | null }[];
  tailoring: { id: string; action: string; payload: unknown; reason: string; createdAt: string }[];
  progress: ProcedureProgressDto;
  can: { work: boolean; manage: boolean };
}

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

/**
 * The stage engine (spec §4): start, check criteria, link outputs, complete and reopen stages of a procedure
 * project. Every command locks the project's stage rows first, so a gate is submitted for approval exactly once
 * when its phase's work is finished.
 */
@Injectable()
export class StagesService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly projects: ProjectsService,
    private readonly approvals: ApprovalsService,
    private readonly flags: FeatureFlagsService,
    private readonly progressService: ProgressService,
  ) {}

  // ---- reads ---------------------------------------------------------------------------------------

  async get(actor: Actor, projectId: string): Promise<ProjectProcedureDto> {
    return this.projects.run(actor, async (tx) => {
      await this.flagOn(tx, actor);
      const project = await this.projects.loadReadable(tx, actor, projectId);
      authorize(actor.principal, 'procedure.read', projectResource(project));
      return this.dto(tx, actor, project.id);
    });
  }

  async progress(actor: Actor, projectId: string): Promise<ProcedureProgressDto> {
    return this.projects.run(actor, async (tx) => {
      await this.flagOn(tx, actor);
      const project = await this.projects.loadReadable(tx, actor, projectId);
      authorize(actor.principal, 'procedure.read', projectResource(project));
      const p = await this.progressService.forProject(tx, actor.organizationId, project.id);
      if (!p) throw notFound('Project procedure');
      return p;
    });
  }

  // ---- commands ------------------------------------------------------------------------------------

  start(actor: Actor, projectId: string, code: string): Promise<ProjectProcedureDto> {
    return this.command(
      actor,
      projectId,
      code,
      'work',
      'procedure.stage.started',
      async (tx, ctx) => {
        const { stage, rows, definition } = ctx;
        if (stage.status === 'done') throw stageDone(stage.code);
        if (stage.status === 'in_progress') return {};
        const block = blockedBy(definition, stage.code, statusMap(rows));
        if (stage.status === 'locked' || block) throw stageLocked(block ?? 'an earlier gate');
        if (stage.status !== 'open') throw invalidState(`${stage.code} cannot be started`);
        await tx.projectStage.updateMany({
          where: { organizationId: actor.organizationId, id: stage.id },
          data: { status: 'in_progress', startedAt: new Date() },
        });
        return {};
      },
    );
  }

  setCriterion(
    actor: Actor,
    projectId: string,
    code: string,
    key: string,
    checked: boolean,
  ): Promise<ProjectProcedureDto> {
    return this.command(
      actor,
      projectId,
      code,
      'work',
      checked ? 'procedure.criterion.checked' : 'procedure.criterion.unchecked',
      async (tx, { stage }) => {
        this.assertWorking(stage);
        const row = await tx.stageCriterion.findFirst({
          where: { organizationId: actor.organizationId, stageId: stage.id, key },
        });
        if (!row) throw notFound('Criterion');
        await tx.stageCriterion.updateMany({
          where: { organizationId: actor.organizationId, id: row.id },
          data: checked
            ? { checkedAt: new Date(), checkedByMembershipId: actor.membershipId }
            : { checkedAt: null, checkedByMembershipId: null },
        });
        return { key, checked };
      },
    );
  }

  linkOutput(
    actor: Actor,
    projectId: string,
    code: string,
    key: string,
    input: LinkOutputInput,
  ): Promise<ProjectProcedureDto> {
    return this.command(
      actor,
      projectId,
      code,
      'work',
      'procedure.output.linked',
      async (tx, { stage }) => {
        this.assertWorking(stage);
        const row = await tx.stageOutput.findFirst({
          where: { organizationId: actor.organizationId, stageId: stage.id, key },
        });
        if (!row) throw notFound('Output');
        const org = actor.organizationId;
        let data: Prisma.StageOutputUpdateManyMutationInput;
        if (input.linkKind === 'url') {
          data = { linkKind: 'url', url: input.url, knowledgeDocumentId: null, fileId: null };
        } else if (input.linkKind === 'knowledge') {
          const doc = await tx.knowledgeDocument.findFirst({
            where: { organizationId: org, id: input.knowledgePageId },
            select: { id: true },
          });
          if (!doc) throw notFound('Knowledge page');
          data = { linkKind: 'knowledge', url: null, knowledgeDocumentId: doc.id, fileId: null };
        } else {
          const file = await tx.storedFile.findFirst({
            where: {
              organizationId: org,
              id: input.fileId,
              status: { in: ['uploaded', 'clean'] },
              deletedAt: null,
            },
            select: { id: true },
          });
          if (!file) throw notFound('File');
          data = { linkKind: 'file', url: null, knowledgeDocumentId: null, fileId: file.id };
        }
        await tx.stageOutput.updateMany({
          where: { organizationId: org, id: row.id },
          data: { ...data, linkedAt: new Date(), linkedByMembershipId: actor.membershipId },
        });
        return { key, linkKind: input.linkKind };
      },
    );
  }

  unlinkOutput(
    actor: Actor,
    projectId: string,
    code: string,
    key: string,
  ): Promise<ProjectProcedureDto> {
    return this.command(
      actor,
      projectId,
      code,
      'work',
      'procedure.output.unlinked',
      async (tx, { stage }) => {
        this.assertWorking(stage);
        const row = await tx.stageOutput.findFirst({
          where: { organizationId: actor.organizationId, stageId: stage.id, key },
        });
        if (!row) throw notFound('Output');
        await tx.stageOutput.updateMany({
          where: { organizationId: actor.organizationId, id: row.id },
          data: {
            linkKind: null,
            url: null,
            knowledgeDocumentId: null,
            fileId: null,
            linkedAt: null,
            linkedByMembershipId: null,
          },
        });
        return { key };
      },
    );
  }

  complete(actor: Actor, projectId: string, code: string): Promise<ProjectProcedureDto> {
    return this.command(
      actor,
      projectId,
      code,
      'work',
      'procedure.stage.completed',
      async (tx, ctx) => {
        const { stage, rows, definition } = ctx;
        if (stage.status === 'done') throw stageDone(stage.code);
        const block = blockedBy(definition, stage.code, statusMap(rows));
        if (stage.status === 'locked' || block) throw stageLocked(block ?? 'an earlier gate');
        if (stage.status !== 'open' && stage.status !== 'in_progress') {
          throw invalidState(`${stage.code} cannot be completed`);
        }
        const missing = await this.missing(tx, actor.organizationId, stage.id);
        if (missing.length) throw stageNotReady(missing);
        const now = new Date();
        await tx.projectStage.updateMany({
          where: { organizationId: actor.organizationId, id: stage.id },
          data: {
            status: 'done',
            startedAt: stage.startedAt ?? now,
            completedAt: now,
            completedByMembershipId: actor.membershipId,
            rejectionReason: null,
          },
        });
        stage.status = 'done';
        stage.completedByMembershipId = actor.membershipId;
        const submitted = await this.submitReadyGates(tx, actor, ctx);
        return { submitted };
      },
    );
  }

  reopen(
    actor: Actor,
    projectId: string,
    code: string,
    reason: string,
  ): Promise<ProjectProcedureDto> {
    return this.command(
      actor,
      projectId,
      code,
      'manage',
      'procedure.stage.reopened',
      async (tx, { stage, rows, definition }) => {
        if (stage.status !== 'done') throw invalidState(`${stage.code} is not done`);
        const org = actor.organizationId;
        await tx.projectStage.updateMany({
          where: { organizationId: org, id: stage.id },
          data: {
            status: 'in_progress',
            completedAt: null,
            completedByMembershipId: null,
            reopenReason: reason,
          },
        });
        // Later gates must be passed again, and the work behind them waits for that (ticks and outputs are kept).
        const gates = rows.filter(
          (r) => r.kind === 'gate' && r.position > stage.position && r.status !== 'locked',
        );
        const cancelled = await this.lockGates(tx, actor, gates, reason);
        const closed = new Set(gates.map((g) => g.code));
        const waiting = rows.filter(
          (r) =>
            r.kind === 'stage' &&
            (r.status === 'open' || r.status === 'in_progress') &&
            gatesBefore(definition, r.code).some((g) => closed.has(g)),
        );
        await tx.projectStage.updateMany({
          where: { organizationId: org, id: { in: waiting.map((r) => r.id) } },
          data: { status: 'locked' },
        });
        const relocked = [...gates, ...waiting]
          .sort((x, y) => x.position - y.position)
          .map((r) => r.code);
        return { reason, relocked, cancelled };
      },
    );
  }

  /**
   * The project is being archived or deleted: a gate that waits for approval is locked again and its request ends.
   * The finished work stays finished; `resubmitGates` asks again when the project comes back.
   */
  async closeGates(tx: Tx, actor: Actor, projectId: string, reason: string): Promise<void> {
    const org = actor.organizationId;
    await lockGateRequests(tx, org, projectId);
    await lockStages(tx, org, projectId);
    const rows = await loadStages(tx, org, projectId);
    const waiting = rows.filter((r) => r.kind === 'gate' && r.status === 'pending');
    await this.lockGates(tx, actor, waiting, reason);
  }

  /** After a restore: gates whose work is finished go for approval again. */
  async resubmitGates(tx: Tx, actor: Actor, projectId: string): Promise<void> {
    const org = actor.organizationId;
    if (!(await this.flags.resolveIn(tx, org)).procedures) return;
    const proc = await projectDefinition(tx, org, projectId);
    if (!proc) return;
    await lockStages(tx, org, projectId);
    const rows = await loadStages(tx, org, projectId);
    await this.submitReadyGates(tx, actor, {
      definition: proc.definition,
      rows,
      project: { id: projectId },
    });
  }

  /**
   * Locks gates again and ends the requests of those that were waiting. A gate is locked BEFORE its request is
   * cancelled: the gate hook then ignores the outcome instead of sending the phase back. Returns the gates whose
   * request ended.
   */
  private async lockGates(
    tx: Tx,
    actor: Actor,
    gates: StageRow[],
    reason: string,
  ): Promise<string[]> {
    const cancelled: string[] = [];
    for (const gate of gates) {
      await tx.projectStage.updateMany({
        where: { organizationId: actor.organizationId, id: gate.id },
        data: {
          status: 'locked',
          approvalRequestId: null,
          completedAt: null,
          completedByMembershipId: null,
        },
      });
      if (gate.status === 'pending' && gate.approvalRequestId) {
        await this.approvals.cancelInTx(tx, actor, gate.approvalRequestId, reason);
        cancelled.push(gate.code);
      }
    }
    return cancelled;
  }

  /**
   * Approves a gate or sends its phase back, from the project. The project's owner and managers (and organization
   * owners) may decide; anybody else must be an approver of the request, as on the Approvals page. Nobody, owners
   * included, decides a gate whose work they finished: somebody else has to look at it.
   */
  async decideGate(
    actor: Actor,
    projectId: string,
    code: string,
    input: DecideGateInput,
  ): Promise<ProjectProcedureDto> {
    const { requestId, revision, leads, own } = await this.projects.run(actor, async (tx) => {
      await this.flagOn(tx, actor);
      const project = await this.projects.loadReadable(tx, actor, projectId);
      authorize(actor.principal, 'procedure.read', projectResource(project));
      const org = actor.organizationId;
      const gate = await tx.projectStage.findFirst({
        where: { organizationId: org, projectId: project.id, code, kind: 'gate' },
      });
      if (!gate) throw notFound('Gate');
      const leads = canLeadProject(actor.principal, 'project.update', project);
      const assigned = gate.approvalRequestId
        ? await tx.approvalStepApprover.findFirst({
            where: {
              organizationId: org,
              requestId: gate.approvalRequestId,
              membershipId: actor.membershipId,
            },
            select: { id: true },
          })
        : null;
      const request =
        gate.status === 'pending' && gate.approvalRequestId
          ? await tx.approvalRequest.findFirst({
              where: { organizationId: org, id: gate.approvalRequestId, status: 'pending' },
              select: { id: true, resourceRevision: true, data: true },
            })
          : null;
      // Read now as well: a request from before this rule carries no list of its own.
      const own =
        request !== null &&
        (await this.excludedFrom(tx, org, project.id, gate.code, request.data)).has(
          actor.membershipId,
        );
      // Whoever finished the phase was left off the request: they are told why, not only "forbidden".
      if (!leads && !assigned && !own) throw forbidden();
      if (project.status === 'archived') throw invalidState('The project is archived');
      if (!request) throw invalidState(`${code} is not waiting for approval`);
      return { requestId: request.id, revision: request.resourceRevision, leads, own };
    });
    if (own) {
      // Before the decision: nobody is added to the request only to be refused.
      await recordDenied(this.db, actor, {
        operation: `approval.decision.${input.decision === 'approve' ? 'approve' : 'request_changes'}`,
        resourceType: 'approval_request',
        resourceId: requestId,
        summary: { code: 'SELF_APPROVAL', gate: code, projectId },
      });
      throw gateSelfApproval();
    }
    await this.approvals.decideTrusted(
      actor,
      requestId,
      input.decision === 'approve'
        ? { decision: 'approve', resourceRevision: revision }
        : { decision: 'request_changes', resourceRevision: revision, reason: input.reason },
      undefined,
      leads,
    );
    return this.get(actor, projectId);
  }

  // ---- internals -----------------------------------------------------------------------------------

  private async flagOn(tx: Tx, actor: Actor): Promise<void> {
    if (!(await this.flags.resolveIn(tx, actor.organizationId)).procedures) {
      throw featureDisabled('procedures');
    }
  }

  /** Members who may not decide a gate: whoever finished its work, and whoever the request itself excludes. */
  private async excludedFrom(
    tx: Tx,
    org: string,
    projectId: string,
    gateCode: string,
    data: unknown,
  ): Promise<ReadonlySet<string>> {
    const proc = await projectDefinition(tx, org, projectId);
    const rows = await loadStages(tx, org, projectId);
    return new Set([
      ...excludedFromData((data ?? {}) as Record<string, unknown>),
      ...(proc ? gateCompleters(proc.definition, gateCode, rows) : []),
    ]);
  }

  private assertWorking(stage: StageRow): void {
    if (stage.status === 'done') throw stageDone(stage.code);
    if (stage.status === 'locked') throw stageLocked('an earlier gate');
    if (stage.status !== 'open' && stage.status !== 'in_progress') {
      throw invalidState(`${stage.code} cannot be changed now`);
    }
  }

  private async missing(tx: Tx, org: string, stageId: string): Promise<string[]> {
    const [criteria, outputs] = await Promise.all([
      tx.stageCriterion.findMany({ where: { organizationId: org, stageId } }),
      tx.stageOutput.findMany({ where: { organizationId: org, stageId } }),
    ]);
    return missingForDone({
      criteria: criteria.map((c) => ({ key: c.key, checked: c.checkedAt !== null })),
      outputs: outputs.map((o) => ({
        key: o.key,
        required: o.required,
        linked: o.linkKind !== null,
      })),
    });
  }

  /**
   * Who may act: `project_stage.update` on the project AND (the stage's owner — its assignee or the holder of its
   * role — or `project.update` on the project). Reopening is for management: the management role holder or
   * `project.update`.
   */
  private async assertMayAct(
    tx: Tx,
    actor: Actor,
    project: Awaited<ReturnType<ProjectsService['loadReadable']>>,
    stage: StageRow,
    mode: 'work' | 'manage',
  ): Promise<void> {
    const resource = projectResource(project);
    const manager = can(actor.principal, 'project.update', resource);
    const roles = await tx.projectRole.findMany({
      where: { organizationId: actor.organizationId, projectId: project.id },
      select: { role: true, membershipId: true },
    });
    const holds = (role: string) =>
      roles.some((r) => r.role === role && r.membershipId === actor.membershipId);
    if (mode === 'manage') {
      if (!manager && !holds('management')) throw forbidden();
      return;
    }
    authorize(actor.principal, 'project_stage.update', resource);
    const owner = stage.assigneeMembershipId === actor.membershipId || holds(stage.ownerRole);
    if (!owner && !manager) throw stageNotOwner(stage.code, stage.ownerRole);
  }

  private async command(
    actor: Actor,
    projectId: string,
    code: string,
    mode: 'work' | 'manage',
    operation: string,
    fn: (tx: Tx, ctx: CommandContext) => Promise<Record<string, unknown>>,
  ): Promise<ProjectProcedureDto> {
    return this.projects.run(actor, async (tx) => {
      await this.flagOn(tx, actor);
      const project = await this.projects.loadReadable(tx, actor, projectId);
      const proc = await projectDefinition(tx, actor.organizationId, project.id);
      if (!proc) throw notFound('Project procedure');
      if (mode === 'manage') await lockGateRequests(tx, actor.organizationId, project.id);
      await lockStages(tx, actor.organizationId, project.id);
      const rows = await loadStages(tx, actor.organizationId, project.id);
      const stage = rows.find((r) => r.code === code && r.kind === 'stage');
      if (!stage) throw notFound('Stage');
      if (stage.status === 'merged')
        throw invalidState(`${code} is merged into ${stage.mergedIntoCode}`);
      await this.assertMayAct(tx, actor, project, stage, mode);
      if (project.status === 'archived') throw invalidState('The project is archived');
      const summary = await fn(tx, { stage, rows, definition: proc.definition, project });
      if (operation === 'procedure.stage.started' || operation === 'procedure.stage.completed') {
        await this.activateDraft(tx, actor, project);
      }
      await recordChange(tx, actor, {
        operation,
        resourceType: 'project',
        resourceId: project.id,
        summary: { stage: code, ...summary } as Prisma.InputJsonValue,
      });
      return this.dto(tx, actor, project.id);
    });
  }

  /**
   * Work on a draft procedure project has begun: it becomes active (audited as a project transition), so the portal and
   * the project list stop calling a running project "draft".
   */
  private async activateDraft(
    tx: Tx,
    actor: Actor,
    project: { id: string; status: string; version: number },
  ): Promise<void> {
    if (project.status !== 'draft') return;
    const done = await tx.project.updateMany({
      where: {
        organizationId: actor.organizationId,
        id: project.id,
        status: 'draft',
        version: project.version,
      },
      data: { status: 'active', version: { increment: 1 }, updatedAt: new Date() },
    });
    if (done.count === 0) return;
    await recordChange(tx, actor, {
      operation: 'project.transition',
      resourceType: 'project',
      resourceId: project.id,
      summary: {
        before: { status: 'draft' },
        after: { status: 'active' },
        reason: 'Procedure work started',
      },
      eventType: 'project.status_changed',
      payload: {
        from: 'draft',
        to: 'active',
        actorMembershipId: actor.membershipId,
        reason: 'Procedure work started',
      },
    });
  }

  /**
   * Submits every gate whose phase is finished: one approval request to the gate's approver role holder. Also used
   * by tailoring: merging away the last open stage of a phase finishes it.
   */
  async submitReadyGates(
    tx: Tx,
    actor: Actor,
    ctx: Pick<CommandContext, 'definition' | 'rows'> & {
      project: { id: string };
      /** Who finished the phase without completing a stage (tailoring): they do not decide its gate either. */
      finishedBy?: string | null | undefined;
    },
  ): Promise<string[]> {
    const submitted: string[] = [];
    for (const gate of readyGates(ctx.definition, ctx.rows)) {
      const def = ctx.definition.gates.find((g) => g.code === gate.code);
      if (!def) continue;
      const org = actor.organizationId;
      await this.ensureTemplate(tx, actor);
      const holder = await tx.projectRole.findFirst({
        where: { organizationId: org, projectId: ctx.project.id, role: def.approverRole },
        select: { membershipId: true },
      });
      // A person holds the role: they decide. A team (no member list) or nobody: the organization owners decide.
      const approvers = holder?.membershipId
        ? [{ type: 'person', membershipId: holder.membershipId }]
        : [{ type: 'role', roleKey: 'owner' }];
      await tx.projectStage.updateMany({
        where: { organizationId: org, id: gate.id },
        data: { status: 'pending', approvalRequestId: null, rejectionReason: null },
      });
      gate.status = 'pending';
      const requestId = await this.approvals.submitInTx(
        tx,
        actor,
        {
          templateKey: GATE_TEMPLATE_KEY,
          resourceType: GATE_RESOURCE,
          resourceId: gate.id,
          resourceRevision: await gateRevision(tx, org, gate.id),
        },
        {
          definition: {
            steps: [
              {
                key: 'gate',
                name: `${gate.code} ${gate.name}`,
                approvers,
                rule: { mode: def.mode },
              },
            ],
            exceptionOwner: { type: 'role', roleKey: 'owner' },
            // Not this rule: after a reopen the approver of one gate becomes the submitter of the next one and may
            // decide it. Whoever finished the work is excluded instead (gates.hook.ts).
            separationOfDuties: false,
          },
          ...(ctx.finishedBy ? { excludedApproverIds: [ctx.finishedBy] } : {}),
        },
      );
      // Auto-approval may already have decided inside the submission: only store the id while still pending.
      await tx.projectStage.updateMany({
        where: { organizationId: org, id: gate.id, status: 'pending', approvalRequestId: null },
        data: { approvalRequestId: requestId },
      });
      submitted.push(gate.code);
    }
    return submitted;
  }

  /** The organization's template record for gate approvals (its definition is never used: see submitReadyGates). */
  private async ensureTemplate(tx: Tx, actor: Actor): Promise<void> {
    const org = actor.organizationId;
    const existing = await tx.approvalTemplate.findFirst({
      where: { organizationId: org, key: GATE_TEMPLATE_KEY },
      select: { id: true },
    });
    if (existing) return;
    const template = await tx.approvalTemplate.create({
      data: {
        organizationId: org,
        key: GATE_TEMPLATE_KEY,
        name: 'Procedure gate',
        resourceType: GATE_RESOURCE,
        latestVersion: 1,
        createdByMembershipId: actor.membershipId,
      },
    });
    await tx.approvalTemplateVersion.create({
      data: {
        organizationId: org,
        templateId: template.id,
        version: 1,
        definition: {
          steps: [
            {
              key: 'gate',
              name: 'Gate approval',
              approvers: [{ type: 'role', roleKey: 'owner' }],
              rule: { mode: 'any' },
            },
          ],
          exceptionOwner: { type: 'role', roleKey: 'owner' },
          separationOfDuties: false,
        },
        createdByMembershipId: actor.membershipId,
      },
    });
  }

  private async dto(tx: Tx, actor: Actor, projectId: string): Promise<ProjectProcedureDto> {
    const org = actor.organizationId;
    const project = await this.projects.loadReadable(tx, actor, projectId);
    const proc = await projectDefinition(tx, org, projectId);
    if (!proc) throw notFound('Project procedure');
    const rows = await loadStages(tx, org, projectId);
    const ids = rows.map((r) => r.id);
    const [criteria, outputs, phases, roles, tailoring, progress] = await Promise.all([
      tx.stageCriterion.findMany({
        where: { organizationId: org, stageId: { in: ids } },
        orderBy: { position: 'asc' },
      }),
      tx.stageOutput.findMany({
        where: { organizationId: org, stageId: { in: ids } },
        orderBy: { position: 'asc' },
      }),
      tx.projectPhase.findMany({
        where: {
          organizationId: org,
          projectId,
          id: { in: [...new Set(rows.map((r) => r.phaseId))] },
        },
        orderBy: { position: 'asc' },
      }),
      tx.projectRole.findMany({
        where: { organizationId: org, projectId },
        select: { role: true, membershipId: true, teamId: true },
      }),
      tx.tailoringLog.findMany({
        where: { organizationId: org, projectId },
        orderBy: { createdAt: 'asc' },
      }),
      this.progressService.forProject(tx, org, projectId),
    ]);
    const requestIds = rows.flatMap((r) => (r.approvalRequestId ? [r.approvalRequestId] : []));
    const docIds = outputs.flatMap((o) => (o.knowledgeDocumentId ? [o.knowledgeDocumentId] : []));
    const fileIds = outputs.flatMap((o) => (o.fileId ? [o.fileId] : []));
    const [requests, docs, files] = await Promise.all([
      tx.approvalRequest.findMany({
        where: { organizationId: org, id: { in: requestIds } },
        select: {
          id: true,
          submitterMembershipId: true,
          data: true,
          approvers: { select: { membershipId: true, status: true } },
        },
      }),
      tx.knowledgeDocument.findMany({
        where: { organizationId: org, id: { in: docIds } },
        select: { id: true, title: true },
      }),
      tx.storedFile.findMany({
        where: { organizationId: org, id: { in: fileIds } },
        select: { id: true, fileName: true },
      }),
    ]);
    const leads = canLeadProject(actor.principal, 'project.update', project);
    const seesApprovals = can(actor.principal, 'approval.read', orgResource(org));
    const status = statusMap(rows);
    const resource = projectResource(project);
    const mayWork = can(actor.principal, 'project_stage.update', resource);
    const manager = can(actor.principal, 'project.update', resource);
    const holds = (role: string) =>
      roles.some((r) => r.role === role && r.membershipId === actor.membershipId);
    return {
      projectId,
      primaryCode: project.procedurePrimaryCode ?? null,
      hybridCodes: project.procedureHybridCodes ?? [],
      phases: phases.map((p) => ({
        id: p.id,
        name: p.name,
        nameAr: p.nameAr ?? null,
        position: p.position,
      })),
      stages: rows.map((r) => {
        const c = criteria.filter((x) => x.stageId === r.id);
        const o = outputs.filter((x) => x.stageId === r.id);
        const request = requests.find((x) => x.id === r.approvalRequestId);
        const mine = request?.approvers.filter((a) => a.membershipId === actor.membershipId) ?? [];
        const waiting =
          r.kind === 'gate' &&
          r.status === 'pending' &&
          project.status !== 'archived' &&
          request !== undefined;
        const own =
          waiting &&
          (gateCompleters(proc.definition, r.code, rows).includes(actor.membershipId) ||
            excludedFromData((request.data ?? {}) as Record<string, unknown>).has(
              actor.membershipId,
            ));
        return {
          id: r.id,
          code: r.code,
          kind: r.kind === 'gate' ? 'gate' : 'stage',
          phaseId: r.phaseId,
          name: r.name,
          nameAr: r.nameAr,
          position: r.position,
          weight: r.weight,
          ownerRole: r.ownerRole,
          assigneeMembershipId: r.assigneeMembershipId,
          status: r.status,
          approvalMode: r.approvalMode,
          approvalRequestId: r.approvalRequestId,
          mergedIntoCode: r.mergedIntoCode,
          reopenReason: r.reopenReason,
          rejectionReason: r.rejectionReason,
          startedAt: iso(r.startedAt),
          completedAt: iso(r.completedAt),
          completedByMembershipId: r.completedByMembershipId,
          missing:
            r.kind === 'stage'
              ? missingForDone({
                  criteria: c.map((x) => ({ key: x.key, checked: x.checkedAt !== null })),
                  outputs: o.map((x) => ({
                    key: x.key,
                    required: x.required,
                    linked: x.linkKind !== null,
                  })),
                })
              : [],
          blockedBy:
            r.kind === 'stage' && r.status !== 'done' && r.status !== 'merged'
              ? blockedBy(proc.definition, r.code, status)
              : null,
          canAct:
            r.kind === 'stage' &&
            mayWork &&
            (manager || r.assigneeMembershipId === actor.membershipId || holds(r.ownerRole)),
          canDecide: waiting && !own && (leads || mine.some((a) => a.status === 'pending')),
          waitingForOther: own,
          noApprover: waiting && !request.approvers.some((a) => a.status === 'pending'),
          canOpenApproval:
            request !== undefined &&
            (seesApprovals ||
              mine.length > 0 ||
              request.submitterMembershipId === actor.membershipId),
          criteria: c.map((x) => ({
            key: x.key,
            text: x.text,
            textAr: x.textAr,
            checked: x.checkedAt !== null,
            checkedAt: iso(x.checkedAt),
          })),
          outputs: o.map((x) => ({
            key: x.key,
            name: x.name,
            nameAr: x.nameAr,
            required: x.required,
            linkKind: x.linkKind,
            url: x.url,
            knowledgeDocumentId: x.knowledgeDocumentId,
            fileId: x.fileId,
            linkTitle:
              docs.find((d) => d.id === x.knowledgeDocumentId)?.title ??
              files.find((f) => f.id === x.fileId)?.fileName ??
              null,
            linkedAt: iso(x.linkedAt),
          })),
        };
      }),
      roles,
      tailoring: tailoring.map((t) => ({
        id: t.id,
        action: t.action,
        payload: t.payload,
        reason: t.reason,
        createdAt: t.createdAt.toISOString(),
      })),
      progress: progress as ProcedureProgressDto,
      can: {
        work: mayWork,
        manage: manager || holds('management'),
      },
    };
  }
}

interface CommandContext {
  stage: StageRow;
  rows: StageRow[];
  definition: NonNullable<Awaited<ReturnType<typeof projectDefinition>>>['definition'];
  project: Awaited<ReturnType<ProjectsService['loadReadable']>>;
}
