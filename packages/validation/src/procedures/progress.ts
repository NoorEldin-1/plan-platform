import type { GateStatus, StageStatus } from './definition.js';

export interface ProgressStage {
  code: string;
  kind: 'stage' | 'gate';
  position: number;
  weight: number;
  status: StageStatus | GateStatus;
}

export interface ProgressInput {
  stages: ProgressStage[];
  buildTasks: { track: string | null; closed: boolean }[];
}

export interface ProgressResult {
  /** Unrounded progress after the gate cap. */
  raw: number;
  /** Rounded for display. */
  value: number;
  /** Sum of stage weights before the first gate that is not approved (100 when every gate is approved). */
  cap: number;
  tracks: { track: string; closed: number; total: number }[];
}

/**
 * Progress = finished stage weights + S7 weight x closed / all build tasks, capped at the first unapproved gate
 * (spec §5, PDF p.11). Gates carry no weight.
 */
export function computeProgress({ stages, buildTasks }: ProgressInput): ProgressResult {
  const ordered = [...stages].sort((a, b) => a.position - b.position);
  const closed = buildTasks.filter((t) => t.closed).length;
  let raw = 0;
  for (const s of ordered) {
    if (s.kind === 'gate') continue;
    if (s.status === 'done') raw += s.weight;
    else if (s.code === 'S7' && buildTasks.length && s.status !== 'merged') {
      raw += (s.weight * closed) / buildTasks.length;
    }
  }
  let cap = 100;
  let acc = 0;
  for (const s of ordered) {
    if (s.kind === 'gate' && s.status !== 'approved') {
      cap = acc;
      break;
    }
    if (s.kind === 'stage') acc += s.weight;
  }
  const by = new Map<string, { closed: number; total: number }>();
  for (const t of buildTasks) {
    if (!t.track) continue;
    const e = by.get(t.track) ?? { closed: 0, total: 0 };
    e.total++;
    if (t.closed) e.closed++;
    by.set(t.track, e);
  }
  const capped = Math.min(raw, cap);
  return {
    raw: capped,
    value: Math.round(capped),
    cap,
    tracks: [...by].sort(([a], [b]) => a.localeCompare(b)).map(([track, v]) => ({ track, ...v })),
  };
}
