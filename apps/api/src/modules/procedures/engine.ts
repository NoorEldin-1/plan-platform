import type { Tx } from '@plan/database';
import { procedureDefinition, type ProcedureDefinition } from '@plan/validation';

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

/** Stages of a gate's phase (the work the gate reviews). */
export function gateStages(def: ProcedureDefinition, gateCode: string): string[] {
  const gate = def.gates.find((g) => g.code === gateCode);
  if (!gate) return [];
  return def.stages.filter((s) => s.phaseKey === gate.afterPhaseKey).map((s) => s.code);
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
