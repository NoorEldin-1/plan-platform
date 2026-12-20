import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import {
  buildStatusLine,
  computeProgress,
  portalVisible,
  type ProgressResult,
} from '@plan/validation';
import { loadStages, projectDefinition, statusMap, type StageRow } from './engine.js';

export interface ProcedureProgressDto {
  progress: number;
  cap: number;
  statusLine: { en: string; ar: string };
  currentStage: { code: string; name: string; nameAr: string; track: string | null } | null;
  nextStage: { code: string; name: string; nameAr: string } | null;
  tracks: ProgressResult['tracks'];
  blockers: string[];
}

const BUILD = 'S7';

/** Build (S7) leaf tasks of projects: track and whether closed. Deleted and cancelled tasks do not count. */
async function buildTasks(
  tx: Tx,
  org: string,
  projectIds: string[],
): Promise<Map<string, { track: string | null; closed: boolean }[]>> {
  const rows = await tx.task.findMany({
    where: {
      organizationId: org,
      projectId: { in: projectIds },
      stageCode: BUILD,
      deletedAt: null,
      status: { not: 'cancelled' },
      children: { none: { deletedAt: null } },
    },
    select: { projectId: true, buildTrack: true, status: true },
  });
  const out = new Map<string, { track: string | null; closed: boolean }[]>();
  for (const r of rows) {
    const list = out.get(r.projectId) ?? [];
    list.push({ track: r.buildTrack, closed: r.status === 'completed' });
    out.set(r.projectId, list);
  }
  return out;
}

function progressOf(rows: StageRow[], tasks: { track: string | null; closed: boolean }[]) {
  return computeProgress({
    stages: rows.map((r) => ({
      code: r.code,
      kind: r.kind === 'gate' ? 'gate' : 'stage',
      position: r.position,
      weight: r.weight,
      status: r.status as never,
    })),
    buildTasks: tasks,
  });
}

/**
 * Calculated progress (0..1) of the procedure projects among `projectIds`; other projects are absent. Used by the
 * task-based progress readers so a procedure project shows its procedure progress everywhere.
 */
export async function procedureRatios(
  tx: Tx,
  org: string,
  projectIds: string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (projectIds.length === 0) return out;
  const stages = await tx.projectStage.findMany({
    where: { organizationId: org, projectId: { in: projectIds } },
    orderBy: { position: 'asc' },
  });
  if (stages.length === 0) return out;
  const by = new Map<string, StageRow[]>();
  for (const s of stages) by.set(s.projectId, [...(by.get(s.projectId) ?? []), s]);
  const tasks = await buildTasks(tx, org, [...by.keys()]);
  for (const [id, rows] of by) out.set(id, progressOf(rows, tasks.get(id) ?? []).value / 100);
  return out;
}

/**
 * Projects (among `projectIds`) whose procedure still hides deliverables from the client portal
 * (`portalRequiresStage`, S8 in the built-in procedures).
 */
export async function portalHiddenProjects(
  tx: Tx,
  org: string,
  projectIds: string[],
): Promise<Set<string>> {
  const hidden = new Set<string>();
  for (const id of new Set(projectIds)) {
    const proc = await projectDefinition(tx, org, id);
    if (!proc) continue;
    const rows = await loadStages(tx, org, id);
    if (!portalVisible({ definition: proc.definition, statuses: statusMap(rows) as never })) {
      hidden.add(id);
    }
  }
  return hidden;
}

/** Why a procedure project still hides its work from clients: the stage that unlocks it and the current stage. */
export interface PortalHoldDto {
  requires: { code: string; name: string; nameAr: string };
  current: { code: string; name: string; nameAr: string } | null;
}

/**
 * The client portal hold of one project (`portalRequiresStage`, S8 Quality check in the built-in procedures); null
 * when the project has no procedure or its work is already visible to clients.
 */
export async function portalHold(
  tx: Tx,
  org: string,
  projectId: string,
): Promise<PortalHoldDto | null> {
  const proc = await projectDefinition(tx, org, projectId);
  if (!proc) return null;
  const rows = await loadStages(tx, org, projectId);
  const status = statusMap(rows);
  const rule = proc.definition.rules.find(
    (r) => r.kind === 'portalRequiresStage' && status[r.requires] !== 'done',
  );
  if (!rule || rule.kind !== 'portalRequiresStage') return null;
  const named = (code: string) => {
    const r = rows.find((x) => x.code === code);
    return { code, name: r?.name ?? code, nameAr: r?.nameAr ?? r?.name ?? code };
  };
  const current = rows
    .filter((r) => r.kind === 'stage' && (r.status === 'in_progress' || r.status === 'open'))
    .sort((a, b) => a.position - b.position)[0];
  return { requires: named(rule.requires), current: current ? named(current.code) : null };
}

/** Progress, current stage and the standard status line of one procedure project. */
@Injectable()
export class ProgressService {
  async forProject(tx: Tx, org: string, projectId: string): Promise<ProcedureProgressDto | null> {
    const project = await tx.project.findFirst({
      where: { organizationId: org, id: projectId },
      select: { title: true, titleAr: true, targetDate: true, procedureTemplateVersionId: true },
    });
    if (!project?.procedureTemplateVersionId) return null;
    const rows = await loadStages(tx, org, projectId);
    const tasks = (await buildTasks(tx, org, [projectId])).get(projectId) ?? [];
    const result = progressOf(rows, tasks);

    const stages = rows.filter((r) => r.kind === 'stage' && r.status !== 'merged');
    const current =
      stages.find((r) => r.status === 'in_progress' || r.status === 'awaiting_signoff') ??
      stages.find((r) => r.status === 'open') ??
      null;
    const pendingGate = rows.find((r) => r.kind === 'gate' && r.status === 'pending');
    const after = current
      ? rows.find(
          (r) =>
            r.position > current.position &&
            r.status !== 'done' &&
            r.status !== 'merged' &&
            r.status !== 'approved',
        )
      : (pendingGate ?? null);
    const openTrack =
      current?.code === BUILD
        ? (result.tracks.find((t) => t.closed < t.total)?.track ?? null)
        : null;
    const blockers = rows.flatMap((r) => {
      if (r.kind === 'gate' && r.status === 'pending') return [`${r.code} awaiting approval`];
      if (r.kind === 'gate' && r.status === 'rejected') return [`${r.code} rejected`];
      if (r.kind === 'stage' && r.rejectionReason && r.status === 'in_progress') {
        return [`${r.code}: ${r.rejectionReason}`];
      }
      return [];
    });
    const blockersAr = rows.flatMap((r) => {
      if (r.kind === 'gate' && r.status === 'pending') return [`${r.code} بانتظار الاعتماد`];
      if (r.kind === 'gate' && r.status === 'rejected') return [`${r.code} مرفوضة`];
      if (r.kind === 'stage' && r.rejectionReason && r.status === 'in_progress') {
        return [`${r.code}: ${r.rejectionReason}`];
      }
      return [];
    });
    const close = project.targetDate.toISOString().slice(0, 10);
    const input = {
      progress: result.value,
      current: current
        ? { code: current.code, name: current.name, nameAr: current.nameAr, track: openTrack }
        : null,
      next: after ? { code: after.code, name: after.name, nameAr: after.nameAr, due: null } : null,
      expectedClose: close,
    };
    return {
      progress: result.value,
      cap: result.cap,
      statusLine: {
        en: buildStatusLine('en', { ...input, project: project.title, blockers }),
        ar: buildStatusLine('ar', {
          ...input,
          project: project.titleAr || project.title,
          blockers: blockersAr,
        }),
      },
      currentStage: input.current,
      nextStage: after ? { code: after.code, name: after.name, nameAr: after.nameAr } : null,
      tracks: result.tracks,
      blockers,
    };
  }
}
