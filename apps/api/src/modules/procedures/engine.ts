import type { Tx } from '@plan/database';
import { canOpen, procedureDefinition, type ProcedureDefinition } from '@plan/validation';
import type { Actor } from '../organizations/actor.js';
import { membershipWithGrants, toSnapshot } from '../organizations/owner-protection.js';

/**
 * Shared, transaction-bound rules of the stage engine (used by the stage commands and by the gate approval hook):
 * which locked stages may open, which gates are ready for approval, and what a rejected gate sends back.
 */

export const GATE_RESOURCE = 'procedure_gate';
export const GATE_TEMPLATE_KEY = 'procedure_gate';

export type StageRow = Awaited<ReturnType<typeof loadStages>>[number];

export async function loadStages(tx: Tx, org: string, projectId: string) {
  return tx.projectStage.findMany({
    where: { organizationId: org, projectId },
    orderBy: { position: 'asc' },
  });
}

/** Row lock on every stage of the project: serializes commands (one gate submission per readiness). */
export async function lockStages(tx: Tx, org: string, projectId: string): Promise<void> {
  await tx.$executeRaw`SELECT "id" FROM "project_stages" WHERE "organization_id" = ${org}::uuid AND "project_id" = ${projectId}::uuid ORDER BY "position" FOR UPDATE`;
}

/**
 * Row lock on the pending gate requests of the project, for commands that cancel them. A decision locks its request
 * first and the stages after it: taking them in the same order keeps the two from waiting for each other.
 */
export async function lockGateRequests(tx: Tx, org: string, projectId: string): Promise<void> {
  await tx.$executeRaw`SELECT r."id" FROM "approval_requests" r WHERE r."organization_id" = ${org}::uuid AND r."resource_type" = ${GATE_RESOURCE} AND r."status" = 'pending' AND r."resource_id" IN (SELECT s."id" FROM "project_stages" s WHERE s."organization_id" = ${org}::uuid AND s."project_id" = ${projectId}::uuid AND s."kind" = 'gate') ORDER BY r."id" FOR UPDATE OF r`;
}

/** An active member as the actor of something the system does on their behalf inside a decision. */
export async function memberActor(
  tx: Tx,
  org: string,
  membershipId: string,
): Promise<Actor | null> {
  const row = await tx.membership.findFirst({
    where: { organizationId: org, id: membershipId },
    include: membershipWithGrants,
  });
  return row
    ? { userId: row.userId, organizationId: org, membershipId, principal: toSnapshot(row) }
    : null;
}

/** The locked version's definition (gates, rules, phases) of a procedure project; null for other projects. */
export async function projectDefinition(
  tx: Tx,
  org: string,
  projectId: string,
): Promise<{ versionId: string; definition: ProcedureDefinition } | null> {
  const project = await tx.project.findFirst({
    where: { organizationId: org, id: projectId },
    select: { procedureTemplateVersionId: true },
  });
  if (!project?.procedureTemplateVersionId) return null;
  const v = await tx.procedureTemplateVersion.findFirst({
    where: { organizationId: org, id: project.procedureTemplateVersionId },
    select: { definition: true },
  });
  if (!v) return null;
  const definition = procedureDefinition.parse(v.definition);
  const rows = await tx.projectStage.findMany({
    where: { organizationId: org, projectId, kind: 'stage' },
    orderBy: { position: 'asc' },
  });
  return {
    versionId: project.procedureTemplateVersionId,
    definition: withExtraStages(definition, rows),
  };
}

/**
 * The definition plus the stages the project added itself (rows with no counterpart in the template version). An
 * extra stage takes the phase it was placed in, so its phase's gate waits for it like for any other stage.
 */
export function withExtraStages(
  def: ProcedureDefinition,
  rows: Pick<StageRow, 'code' | 'phaseId' | 'name' | 'nameAr' | 'weight' | 'ownerRole'>[],
): ProcedureDefinition {
  const known = new Map(def.stages.map((s) => [s.code, s.phaseKey]));
  const phaseOf = new Map(
    rows.flatMap((r) => (known.has(r.code) ? [[r.phaseId, known.get(r.code)!] as const] : [])),
  );
  const extra = rows.flatMap((r) => {
    const phaseKey = phaseOf.get(r.phaseId);
    if (known.has(r.code) || !phaseKey) return [];
    return [
      {
        code: r.code,
        phaseKey,
        name: r.name,
        nameAr: r.nameAr,
        weight: r.weight,
        ownerRole: r.ownerRole as ProcedureDefinition['stages'][number]['ownerRole'],
        required: false,
        criteria: [],
        outputs: [],
      },
    ];
  });
  return extra.length ? { ...def, stages: [...def.stages, ...extra] } : def;
}

export function statusMap(rows: StageRow[]): Record<string, string> {
  return Object.fromEntries(rows.map((r) => [r.code, r.status]));
}

function phasePosition(def: ProcedureDefinition): Map<string, number> {
  return new Map(def.phases.map((p) => [p.key, p.position]));
}

/** Gates that must be approved before `code` may open: the gates blocking it and every gate of an earlier phase. */
export function gatesBefore(def: ProcedureDefinition, code: string): string[] {
  const pos = phasePosition(def);
  const stage = def.stages.find((s) => s.code === code);
  const mine = stage ? (pos.get(stage.phaseKey) ?? 0) : 0;
  return def.gates
    .filter(
      (g) => g.blocks.stagesUntilApproved.includes(code) || (pos.get(g.afterPhaseKey) ?? 0) < mine,
    )
    .map((g) => g.code);
}

/** What holds a stage back now: a gate that blocks it, a stage it needs, or an unapproved gate of an earlier phase. */
export function blockedBy(
  def: ProcedureDefinition,
  code: string,
  status: Record<string, string>,
): string | null {
  const block = canOpen(code, { definition: def, statuses: status as never });
  if (!block.ok) return block.blockedBy;
  return (
    gatesBefore(def, code).find((g) => status[g] !== undefined && status[g] !== 'approved') ?? null
  );
}

/** Stages of a gate's phase (the work the gate reviews). */
export function gateStages(def: ProcedureDefinition, gateCode: string): string[] {
  const gate = def.gates.find((g) => g.code === gateCode);
  if (!gate) return [];
  return def.stages.filter((s) => s.phaseKey === gate.afterPhaseKey).map((s) => s.code);
}

/** Members who finished work the gate reviews: none of them may decide it. */
export function gateCompleters(
  def: ProcedureDefinition,
  gateCode: string,
  rows: Pick<StageRow, 'code' | 'kind' | 'status' | 'completedByMembershipId'>[],
): string[] {
  const work = new Set(gateStages(def, gateCode));
  return [
    ...new Set(
      rows.flatMap((r) =>
        r.kind === 'stage' &&
        r.status === 'done' &&
        work.has(r.code) &&
        r.completedByMembershipId !== null
          ? [r.completedByMembershipId]
          : [],
      ),
    ),
  ].sort();
}

/** Opens every locked stage whose gates are all approved. Returns the codes opened. */
export async function openUnlocked(
  tx: Tx,
  org: string,
  def: ProcedureDefinition,
  rows: StageRow[],
): Promise<string[]> {
  const status = statusMap(rows);
  const opened: string[] = [];
  for (const r of rows) {
    if (r.kind !== 'stage' || r.status !== 'locked') continue;
    if (
      gatesBefore(def, r.code).every((g) => status[g] === undefined || status[g] === 'approved')
    ) {
      await tx.projectStage.updateMany({
        where: { organizationId: org, id: r.id, status: 'locked' },
        data: { status: 'open' },
      });
      r.status = 'open';
      opened.push(r.code);
    }
  }
  return opened;
}

/** Gates whose phase work is finished (done or merged) and whose earlier gates are approved: ready to submit. */
export function readyGates(def: ProcedureDefinition, rows: StageRow[]): StageRow[] {
  const status = statusMap(rows);
  return rows.filter((r) => {
    if (r.kind !== 'gate' || (r.status !== 'locked' && r.status !== 'rejected')) return false;
    const work = gateStages(def, r.code);
    if (!work.every((c) => status[c] === 'done' || status[c] === 'merged')) return false;
    const pos = phasePosition(def);
    const gate = def.gates.find((g) => g.code === r.code);
    const mine = gate ? (pos.get(gate.afterPhaseKey) ?? 0) : 0;
    return def.gates
      .filter((g) => (pos.get(g.afterPhaseKey) ?? 0) < mine)
      .every((g) => status[g.code] === 'approved');
  });
}

/**
 * Revision of a gate for the approval engine: 1 + the requests already decided for it. A pending request keeps the
 * revision it was submitted with, so the decision is never superseded by its own submission.
 */
export async function gateRevision(tx: Tx, org: string, gateId: string): Promise<number> {
  const decided = await tx.approvalRequest.count({
    where: {
      organizationId: org,
      resourceType: GATE_RESOURCE,
      resourceId: gateId,
      status: { not: 'pending' },
    },
  });
  return decided + 1;
}
