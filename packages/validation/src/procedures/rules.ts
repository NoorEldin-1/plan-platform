import { REQUIRED_GATE_CODES, REQUIRED_STAGE_CODES } from './definition.js';
import type { GateStatus, ProcedureDefinition, StageStatus } from './definition.js';

export interface StageSnapshot {
  criteria: { key: string; checked: boolean }[];
  outputs: { key: string; required: boolean; linked: boolean }[];
}

/** Items that still stop a stage from being marked done: `criterion:<key>` / `output:<key>`. [] = ready. */
export function missingForDone(stage: StageSnapshot): string[] {
  return [
    ...stage.criteria.filter((c) => !c.checked).map((c) => `criterion:${c.key}`),
    ...stage.outputs.filter((o) => o.required && !o.linked).map((o) => `output:${o.key}`),
  ];
}

export interface ProcedureSnapshot {
  definition: Pick<ProcedureDefinition, 'gates' | 'rules'>;
  statuses: Record<string, StageStatus | GateStatus | undefined>;
}

/** Whether a stage may be opened/started: gate blocks and `stageRequiresStage` rules (spec §4.2). */
export function canOpen(
  stageCode: string,
  snap: ProcedureSnapshot,
): { ok: true } | { ok: false; blockedBy: string } {
  for (const g of snap.definition.gates) {
    if (g.blocks.stagesUntilApproved.includes(stageCode) && snap.statuses[g.code] !== 'approved') {
      return { ok: false, blockedBy: g.code };
    }
  }
  for (const r of snap.definition.rules) {
    if (
      r.kind === 'stageRequiresStage' &&
      r.stage === stageCode &&
      snap.statuses[r.requires] !== 'done'
    ) {
      return { ok: false, blockedBy: r.requires };
    }
  }
  return { ok: true };
}

/** Whether the client portal may show deliverables/POC items yet (`portalRequiresStage`). */
export function portalVisible(snap: ProcedureSnapshot): boolean {
  return snap.definition.rules.every(
    (r) => r.kind !== 'portalRequiresStage' || snap.statuses[r.requires] === 'done',
  );
}

/** Merges allowed by the PDF (p.14): small site S4 into S3, internal project S10 into an internal demo. */
export const ALLOWED_MERGES: readonly { from: string; to: string }[] = [
  { from: 'S4', to: 'S3' },
  { from: 'S10', to: 'internal_demo' },
];

export type TailoringAction =
  | { kind: 'merge'; from: string; to: string }
  | {
      kind: 'add_hybrid_track';
      fromCode: string;
      tracks: string[];
      extras?: ProcedureDefinition['extras'];
    };

const REQUIRED = new Set<string>([...REQUIRED_STAGE_CODES, ...REQUIRED_GATE_CODES]);

/** Throws `STAGE_REQUIRED:<code>` before any change when an action would touch a required stage or gate. */
export function assertTailorable(actions: TailoringAction[]): void {
  for (const a of actions) {
    if (a.kind !== 'merge') continue;
    if (REQUIRED.has(a.from)) throw new Error(`STAGE_REQUIRED:${a.from}`);
    if (!ALLOWED_MERGES.some((m) => m.from === a.from && m.to === a.to)) {
      throw new Error(`MERGE_NOT_ALLOWED:${a.from}->${a.to}`);
    }
  }
}

/**
 * Applies tailoring to a definition. A merged stage keeps its row with weight 0 and `mergedInto`, and its weight
 * moves to S7 so the total stays 100 (PDF p.14). Hybrid tracks add the second template's tracks and extras.
 */
export function applyTailoring(
  d: ProcedureDefinition,
  actions: TailoringAction[],
): ProcedureDefinition {
  assertTailorable(actions);
  const next: ProcedureDefinition = structuredClone(d);
  for (const a of actions) {
    if (a.kind === 'merge') {
      const stage = next.stages.find((s) => s.code === a.from);
      const build = next.stages.find((s) => s.code === 'S7');
      if (!stage || !build) throw new Error(`STAGE_NOT_FOUND:${stage ? 'S7' : a.from}`);
      if (stage.mergedInto) continue;
      build.weight += stage.weight;
      stage.weight = 0;
      stage.mergedInto = a.to;
    } else {
      for (const t of a.tracks) if (!next.tracks.includes(t)) next.tracks.push(t);
      for (const e of a.extras ?? []) {
        if (next.stages.some((s) => s.code === e.stage)) next.extras.push(structuredClone(e));
      }
    }
  }
  return next;
}
