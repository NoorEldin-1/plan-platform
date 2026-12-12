/** Pure sprint rules: dates, overlap, what "unfinished" means and what closing a sprint moves where. */

export type TaskStatusName =
  | 'backlog'
  | 'todo'
  | 'in_progress'
  | 'submitted'
  | 'in_review'
  | 'pending_approval'
  | 'changes_requested'
  | 'completed'
  | 'blocked'
  | 'cancelled';

/** Completed and cancelled work is finished: everything else is carried over when the sprint closes. */
export function isUnfinished(status: string): boolean {
  return status !== 'completed' && status !== 'cancelled';
}

/** Tasks that may be planned into a sprint or the backlog (finished work is not planned any more). */
export const isPlannable = isUnfinished;

export interface DateRange {
  start: string; // yyyy-mm-dd
  end: string;
}

export const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Calendar-valid yyyy-mm-dd (rejects 2026-02-30). */
export function isCalendarDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** A sprint lasts at least one day and ends on or after it starts. */
export function validDateRange(r: DateRange): boolean {
  return isCalendarDate(r.start) && isCalendarDate(r.end) && r.end >= r.start;
}

/** Inclusive ranges overlap when each starts on or before the other's end. */
export function rangesOverlap(a: DateRange, b: DateRange): boolean {
  return a.start <= b.end && b.start <= a.end;
}

export interface CloseTask {
  id: string;
  status: string;
  storyPoints: number | null;
  /** Current rank inside the sprint (null when never ordered). */
  rank: string | null;
  createdAt: string;
}

export type CloseTarget = { type: 'backlog' } | { type: 'sprint'; sprintId: string };

export interface ClosePlan {
  /** Tasks that stay in the closed sprint (finished work). */
  finished: string[];
  /** Tasks that move, in the order they will be appended to the target. */
  carried: string[];
  pointsPlanned: number;
  pointsCompleted: number;
}

const pts = (t: CloseTask): number => t.storyPoints ?? 0;

/**
 * Splits a sprint's tasks into finished and carried-over work. Planned points exclude cancelled tasks, completed
 * points count completed tasks only. Carried tasks keep their relative order (rank, then creation, then id).
 */
export function planClose(tasks: readonly CloseTask[]): ClosePlan {
  const ordered = [...tasks].sort((a, b) => {
    if (a.rank !== null && b.rank !== null && a.rank !== b.rank) return a.rank < b.rank ? -1 : 1;
    if ((a.rank === null) !== (b.rank === null)) return a.rank === null ? 1 : -1;
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return {
    finished: ordered.filter((t) => !isUnfinished(t.status)).map((t) => t.id),
    carried: ordered.filter((t) => isUnfinished(t.status)).map((t) => t.id),
    pointsPlanned: ordered.filter((t) => t.status !== 'cancelled').reduce((a, t) => a + pts(t), 0),
    pointsCompleted: ordered
      .filter((t) => t.status === 'completed')
      .reduce((a, t) => a + pts(t), 0),
  };
}
