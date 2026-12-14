/**
 * Workflow list filters (task 4.2). They live in the URL (`/automation?q=&state=`) so a filtered list can be shared
 * and reloaded. Pure.
 */
import type { Workflow } from '../../lib/api/automation';

export const WORKFLOW_STATES = ['all', 'enabled', 'disabled', 'draft', 'archived'] as const;
export type WorkflowStateFilter = (typeof WORKFLOW_STATES)[number];

export interface WorkflowFilters {
  q: string;
  state: WorkflowStateFilter;
}

const first = (v: string | string[] | undefined): string =>
  (Array.isArray(v) ? v[0] : v)?.trim() ?? '';

/** Reads the filters from the search params; unknown values fall back to the defaults. */
export function parseWorkflowFilters(
  sp: Record<string, string | string[] | undefined>,
): WorkflowFilters {
  const state = first(sp.state);
  return {
    q: first(sp.q).slice(0, 120),
    state: (WORKFLOW_STATES as readonly string[]).includes(state)
      ? (state as WorkflowStateFilter)
      : 'all',
  };
}

/** Where a workflow is in its life: never published (draft), on, off, or archived. */
export function workflowState(w: Workflow): Exclude<WorkflowStateFilter, 'all'> {
  if (w.archived) return 'archived';
  if (w.latestVersion === 0) return 'draft';
  return w.enabled ? 'enabled' : 'disabled';
}

export function filterWorkflows(items: Workflow[], f: WorkflowFilters): Workflow[] {
  const q = f.q.toLocaleLowerCase();
  return items.filter((w) => {
    const state = workflowState(w);
    // Archived workflows only show when asked for.
    if (f.state === 'all' ? state === 'archived' : state !== f.state) return false;
    return !q || w.name.toLocaleLowerCase().includes(q);
  });
}
