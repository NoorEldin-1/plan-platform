import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { Prisma, Tx } from '@plan/database';
import { can } from '@plan/permissions';
import { assertTailorable, type TailoringRequestInput } from '@plan/validation';
import {
  ChangeRequestAppliers,
  ChangeRequestsService,
  type ApprovedChange,
} from '../change-requests/index.js';
import type { Actor } from '../organizations/actor.js';
import { auditChannel, recordChange } from '../organizations/audit.js';
import { forbidden, notFound } from '../organizations/errors.js';
import { ProjectsService, projectResource } from '../projects/index.js';
import { featureDisabled } from '../tenant-settings/require-feature.js';
import { FeatureFlagsService } from '../tenant-settings/feature-flags.service.js';
import { loadStages, lockStages, openUnlocked, projectDefinition } from './engine.js';
import { tailoringError } from './instantiate.service.js';
import { invalidState, stageDone } from './procedures.errors.js';
import { StagesService } from './stages.service.js';

/** Changing the procedure is a management decision: `project.update` on the project or the management role holder. */
export async function assertProcedureManager(
  tx: Tx,
  actor: Actor,
  project: Awaited<ReturnType<ProjectsService['loadReadable']>>,
): Promise<void> {
  if (can(actor.principal, 'project.update', projectResource(project))) return;
  const holder = await tx.projectRole.findFirst({
    where: {
      organizationId: actor.organizationId,
      projectId: project.id,
      role: 'management',
      membershipId: actor.membershipId,
    },
    select: { id: true },
  });
  if (!holder) throw forbidden();
}

export const TAILORING_KIND = 'procedure_tailoring';

const BUILD = 'S7';

interface MergeAction {
  kind: 'merge';
  from: string;
  to: string;
}

interface TailoringPayload {
  actions: MergeAction[];
  reason: string;
}

export interface TailoringRequestDto {
  changeRequestId: string;
  status: string;
  approvalRequestId: string | null;
}

/**
 * Tailoring after a project was created (spec §6): the request is validated now (required stages, allowed merges,
 * stages already done) and becomes a change request of kind `procedure_tailoring`. The procedure changes only when
 * that change request is approved: the applier below merges the stages, moves their weight to S7 and logs each
 * action against the change request, in the approval decision's transaction.
 */
@Injectable()
export class TailoringService implements OnModuleInit {
  constructor(
    private readonly projects: ProjectsService,
    private readonly changeRequests: ChangeRequestsService,
    private readonly appliers: ChangeRequestAppliers,
    private readonly stages: StagesService,
    private readonly flags: FeatureFlagsService,
  ) {}

  onModuleInit(): void {
    this.appliers.use(TAILORING_KIND, (change) => this.apply(change));
  }

  async request(
    actor: Actor,
    projectId: string,
    body: TailoringRequestInput,
  ): Promise<TailoringRequestDto> {
    return this.projects.run(actor, async (tx) => {
      const org = actor.organizationId;
      if (!(await this.flags.resolveIn(tx, org)).procedures) throw featureDisabled('procedures');
      const project = await this.projects.loadReadable(tx, actor, projectId);
      await assertProcedureManager(tx, actor, project);
      if (project.status === 'archived') throw invalidState('The project is archived');
      const proc = await projectDefinition(tx, org, project.id);
      if (!proc) throw notFound('Project procedure');

      try {
        assertTailorable(body.actions);
      } catch (e) {
        throw tailoringError(e);
      }
      const rows = await loadStages(tx, org, project.id);
      for (const a of body.actions) {
        const stage = rows.find((r) => r.kind === 'stage' && r.code === a.from);
        if (!stage) throw notFound('Stage');
        if (stage.status === 'done') throw stageDone(stage.code);
        if (stage.status === 'merged') {
          throw invalidState(`${stage.code} is already merged into ${stage.mergedIntoCode}`);
        }
      }

      const summary = body.actions.map((a) => `${a.from}->${a.to}`).join(', ');
      const payload: TailoringPayload = { actions: body.actions, reason: body.reason };
      const cr = await this.changeRequests.createTrusted(tx, actor, project.id, {
        kind: TAILORING_KIND,
        title: `Procedure tailoring: merge ${summary}`,
        description: body.reason,
        payload: payload as unknown as Prisma.InputJsonValue,
      });
      await recordChange(tx, actor, {
        operation: 'procedure.tailoring.requested',
        resourceType: 'project',
        resourceId: project.id,
        summary: { changeRequestId: cr.id, actions: summary },
      });
      return {
        changeRequestId: cr.id,
        status: cr.status,
        approvalRequestId: cr.approvalRequestId,
      };
    });
  }

  /**
   * Runs inside the approval decision. A stage finished (or merged) since the request was made is skipped rather
   * than failing the decision; the audit entry lists what was applied and what was skipped.
   */
  private async apply(change: ApprovedChange): Promise<void> {
    const { tx, organizationId: org, projectId } = change;
    const payload = change.payload as TailoringPayload | null;
    if (!payload?.actions?.length) return;
    const proc = await projectDefinition(tx, org, projectId);
    if (!proc) return;
    await lockStages(tx, org, projectId);
    const rows = await loadStages(tx, org, projectId);
    const build = rows.find((r) => r.kind === 'stage' && r.code === BUILD);
    const applied: string[] = [];
    const skipped: string[] = [];
    for (const a of payload.actions) {
      const stage = rows.find((r) => r.kind === 'stage' && r.code === a.from);
      if (!stage || !build || stage.status === 'done' || stage.status === 'merged') {
        skipped.push(a.from);
        continue;
      }
      await tx.projectStage.updateMany({
        where: { organizationId: org, id: stage.id },
        data: { status: 'merged', weight: 0, mergedIntoCode: a.to },
      });
      await tx.projectStage.updateMany({
        where: { organizationId: org, id: build.id },
        data: { weight: { increment: stage.weight } },
      });
      build.weight += stage.weight;
      stage.weight = 0;
      stage.status = 'merged';
      stage.mergedIntoCode = a.to;
      await tx.tailoringLog.create({
        data: {
          organizationId: org,
          projectId,
          action: 'merge',
          payload: { from: a.from, to: a.to } as Prisma.InputJsonValue,
          reason: payload.reason,
          actorMembershipId: change.actorMembershipId,
          changeRequestId: change.changeRequestId,
        },
      });
      applied.push(`${a.from}->${a.to}`);
    }

    const actor = await this.systemActor(tx, org, change.actorMembershipId);
    const opened = applied.length ? await openUnlocked(tx, org, proc.definition, rows) : [];
    const submitted =
      applied.length && actor
        ? await this.stages.submitReadyGates(tx, actor, {
            definition: proc.definition,
            rows,
            project: { id: projectId },
          })
        : [];
    await tx.auditLog.create({
      data: {
        organizationId: org,
        actorUserId: actor?.userId ?? null,
        operation: 'procedure.tailoring.applied',
        ...auditChannel(),
        resourceType: 'project',
        resourceId: projectId,
        summary: {
          changeRequestId: change.changeRequestId,
          approvalRequestId: change.approvalRequestId,
          applied,
          skipped,
          opened,
          submitted,
        },
        outcome: 'success',
      },
    });
  }

  /**
   * The member a gate request is submitted as when a tailoring approval finishes a phase (the deciding member).
   * The approval engine only reads the organization and membership from it, never its grants.
   */
  private async systemActor(tx: Tx, org: string, membershipId: string): Promise<Actor | null> {
    const m = await tx.membership.findFirst({
      where: { organizationId: org, id: membershipId },
      select: { userId: true, status: true },
    });
    if (!m) return null;
    return {
      userId: m.userId,
      organizationId: org,
      membershipId,
      principal: {
        userId: m.userId,
        organizationId: org,
        membershipId,
        status: m.status,
        membershipType: 'internal',
        grants: [],
      },
    };
  }
}
