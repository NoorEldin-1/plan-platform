import type { Tx } from '@plan/database';
import type {
  ApprovalDescriber,
  ApprovalResourceHook,
  ApprovalSubject,
} from '../approvals/index.js';
import {
  GATE_RESOURCE,
  gateRevision,
  gateStages,
  loadStages,
  lockStages,
  openUnlocked,
  projectDefinition,
} from './engine.js';
import { auditChannel } from '../organizations/audit.js';

/**
 * The approval engine's contract with procedure gates. Runs INSIDE the decision's transaction:
 *  - approved: the gate is approved and every stage it held back opens;
 *  - rejected / changes requested / cancelled: the gate is rejected and the last finished stage of its phase goes
 *    back to in progress with the reason (completing it again resubmits the gate);
 *  - superseded: nothing (a newer request for the same gate replaces it).
 * A decision on a request the gate does not point at (or one already applied) changes nothing.
 */
export const procedureGateHook: ApprovalResourceHook = {
  resourceType: GATE_RESOURCE,

  async getSnapshot(tx, ref) {
    const gate = await tx.projectStage.findFirst({
      where: { organizationId: ref.organizationId, id: ref.resourceId, kind: 'gate' },
      select: { id: true, projectId: true },
    });
    if (!gate) return null;
    const project = await tx.project.findFirst({
      where: { organizationId: ref.organizationId, id: gate.projectId },
      select: { workspaceId: true },
    });
    return {
      revision: await gateRevision(tx, ref.organizationId, gate.id),
      scope: { projectId: gate.projectId, workspaceId: project?.workspaceId ?? null },
    };
  },

  async onOutcome(ctx) {
    if (ctx.outcome === 'superseded') return;
    const tx: Tx = ctx.tx;
    const org = ctx.organizationId;
    const gate = await tx.projectStage.findFirst({
      where: { organizationId: org, id: ctx.resourceId, kind: 'gate' },
    });
    if (!gate) return;
    await lockStages(tx, org, gate.projectId);
    const rows = await loadStages(tx, org, gate.projectId);
    const current = rows.find((r) => r.id === gate.id);
    if (!current || current.status !== 'pending') return;
    if (current.approvalRequestId !== null && current.approvalRequestId !== ctx.requestId) return;
    const proc = await projectDefinition(tx, org, gate.projectId);
    if (!proc) return;

    const approved = ctx.outcome === 'approved';
    await tx.projectStage.updateMany({
      where: { organizationId: org, id: gate.id },
      data: {
        status: approved ? 'approved' : 'rejected',
        approvalRequestId: ctx.requestId,
        completedAt: approved ? ctx.occurredAt : null,
        completedByMembershipId: approved ? ctx.actorMembershipId : null,
        rejectionReason: approved ? null : (ctx.reason ?? null),
      },
    });
    current.status = approved ? 'approved' : 'rejected';

    let opened: string[] = [];
    let returned: string | null = null;
    if (approved) {
      opened = await openUnlocked(tx, org, proc.definition, rows);
    } else {
      const work = new Set(gateStages(proc.definition, gate.code));
      const last = [...rows]
        .reverse()
        .find((r) => r.kind === 'stage' && work.has(r.code) && r.status === 'done');
      if (last) {
        await tx.projectStage.updateMany({
          where: { organizationId: org, id: last.id },
          data: {
            status: 'in_progress',
            completedAt: null,
            completedByMembershipId: null,
            rejectionReason: ctx.reason ?? `${gate.code} was not approved`,
          },
        });
        returned = last.code;
      }
    }

    const actorUser = ctx.actorMembershipId
      ? await tx.membership.findFirst({
          where: { id: ctx.actorMembershipId, organizationId: org },
          select: { userId: true },
        })
      : null;
    await tx.auditLog.create({
      data: {
        organizationId: org,
        actorUserId: actorUser?.userId ?? null,
        operation: approved ? 'procedure.gate.approved' : 'procedure.gate.rejected',
        ...auditChannel(),
        resourceType: 'project',
        resourceId: gate.projectId,
        summary: {
          gate: gate.code,
          approvalRequestId: ctx.requestId,
          outcome: ctx.outcome,
          reason: ctx.reason,
          opened,
          returned,
        },
        outcome: 'success',
      },
    });
  },
};

/**
 * Names procedure gate requests on the approval screens: the project's title and the gate ("G1 Management
 * approval" / "G1 اعتماد الإدارة"), linking to the project's Procedure tab.
 */
export const describeProcedureGates: ApprovalDescriber = async (tx, organizationId, ids) => {
  const gates = await tx.projectStage.findMany({
    where: { organizationId, id: { in: ids }, kind: 'gate' },
    select: { id: true, projectId: true, code: true, name: true, nameAr: true },
  });
  const projects = await tx.project.findMany({
    where: { organizationId, id: { in: [...new Set(gates.map((g) => g.projectId))] } },
    select: { id: true, title: true, titleAr: true },
  });
  const titles = new Map(projects.map((p) => [p.id, p]));
  const out = new Map<string, ApprovalSubject>();
  for (const g of gates) {
    const project = titles.get(g.projectId);
    if (!project) continue;
    out.set(g.id, {
      title: project.title,
      titleAr: project.titleAr || project.title,
      detail: `${g.code} ${g.name}`,
      detailAr: `${g.code} ${g.nameAr || g.name}`,
      link: `/projects/${g.projectId}/procedure`,
    });
  }
  return out;
};
