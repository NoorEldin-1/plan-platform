import { z } from 'zod';
import { uuid } from '../org/index.js';

// ---------------------------------------------------------------------------
// Task dependencies and schedule (task 2.4). Pure rules shared by the API and the web client.
// ---------------------------------------------------------------------------

/** Spec p.5 names dependencies without types; the reference timeline draws finish-to-start arrows only. */
export const DEPENDENCY_TYPES = ['finish_to_start'] as const;
export type DependencyType = (typeof DEPENDENCY_TYPES)[number];

/** `POST /tasks/:id/dependencies`: `:id` is the successor (the task that waits), the body names its blocker. */
export const createDependency = z
  .object({
    predecessorId: uuid,
    type: z.enum(DEPENDENCY_TYPES).default('finish_to_start'),
  })
  .strict();
export type CreateDependencyInput = z.output<typeof createDependency>;

export interface DependencyEdge {
  predecessorId: string;
  successorId: string;
}

/**
 * The tasks on a path that runs from `from` to `to` following predecessor -> successor edges (both ends
 * included), or null when `to` is unreachable. Breadth-first, so the path is a shortest one; deterministic for
 * a given edge order. `from === to` is the one-node path.
 */
export function findDependencyPath(
  edges: readonly DependencyEdge[],
  from: string,
  to: string,
): string[] | null {
  if (from === to) return [from];
  const next = new Map<string, string[]>();
  for (const e of edges) {
    const list = next.get(e.predecessorId);
    if (list) list.push(e.successorId);
    else next.set(e.predecessorId, [e.successorId]);
  }
  const previous = new Map<string, string>();
  const seen = new Set<string>([from]);
  let frontier = [from];
  while (frontier.length > 0) {
    const following: string[] = [];
    for (const node of frontier) {
      for (const n of next.get(node) ?? []) {
        if (seen.has(n)) continue;
        seen.add(n);
        previous.set(n, node);
        if (n === to) {
          const path = [to];
          for (let cur = to; cur !== from;) {
            cur = previous.get(cur) as string;
            path.push(cur);
          }
          return path.reverse();
        }
        following.push(n);
      }
    }
    frontier = following;
  }
  return null;
}

export type NewEdgeCheck = { ok: true } | { ok: false; reason: 'self' | 'cycle'; path: string[] };

/**
 * Whether adding `predecessorId -> successorId` keeps the graph acyclic. A self-link is its own reason; any
 * other cycle is reported with the path that closes it: `[predecessor, successor, ..., predecessor]`.
 */
export function checkNewEdge(
  edges: readonly DependencyEdge[],
  predecessorId: string,
  successorId: string,
): NewEdgeCheck {
  if (predecessorId === successorId) return { ok: false, reason: 'self', path: [predecessorId] };
  const back = findDependencyPath(edges, successorId, predecessorId);
  if (back) return { ok: false, reason: 'cycle', path: [predecessorId, ...back] };
  return { ok: true };
}

export interface ScheduleDates {
  /** `YYYY-MM-DD` or null (unscheduled). */
  startDate: string | null;
  dueDate: string | null;
}

const DAY_MS = 86_400_000;
const dayNumber = (d: string): number => Math.floor(Date.parse(`${d}T00:00:00Z`) / DAY_MS);

/**
 * Finish-to-start rule: the successor must not start before the predecessor is due. The same day is allowed.
 * Returns the overlap in days (>= 1) when the schedule breaks the link, null when it holds or when a date needed
 * for the comparison is missing (unscheduled work is reported separately, never as a violation).
 */
export function scheduleOverlapDays(
  predecessor: ScheduleDates,
  successor: ScheduleDates,
): number | null {
  if (!predecessor.dueDate || !successor.startDate) return null;
  const overlap = dayNumber(predecessor.dueDate) - dayNumber(successor.startDate);
  return overlap > 0 ? overlap : null;
}

export const isScheduled = (t: ScheduleDates): boolean =>
  t.startDate !== null && t.dueDate !== null;
