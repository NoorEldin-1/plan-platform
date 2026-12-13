import { describe, expect, it } from 'vitest';
import type { Workflow } from '../../lib/api/automation';
import { filterWorkflows, parseWorkflowFilters, workflowState } from './list-logic';

const wf = (name: string, patch: Partial<Workflow>): Workflow =>
  ({ name, archived: false, latestVersion: 1, enabled: true, ...patch }) as Workflow;

const items = [
  wf('Escalate overdue', {}),
  wf('Weekly digest', { enabled: false }),
  wf('Draft idea', { latestVersion: 0, enabled: false }),
  wf('Old one', { archived: true }),
];

describe('workflow filters', () => {
  it('reads q and state from the URL and drops unknown values', () => {
    expect(parseWorkflowFilters({ q: ' dig ', state: 'disabled' })).toEqual({
      q: 'dig',
      state: 'disabled',
    });
    expect(parseWorkflowFilters({ state: 'bogus', q: ['a', 'b'] })).toEqual({
      q: 'a',
      state: 'all',
    });
  });

  it('derives the state of each workflow', () => {
    expect(items.map(workflowState)).toEqual(['enabled', 'disabled', 'draft', 'archived']);
  });

  it('filters by state and name; archived only when asked for', () => {
    const names = (f: Parameters<typeof filterWorkflows>[1]) =>
      filterWorkflows(items, f).map((w) => w.name);
    expect(names({ q: '', state: 'all' })).toEqual([
      'Escalate overdue',
      'Weekly digest',
      'Draft idea',
    ]);
    expect(names({ q: '', state: 'archived' })).toEqual(['Old one']);
    expect(names({ q: 'WEEK', state: 'all' })).toEqual(['Weekly digest']);
    expect(names({ q: 'week', state: 'enabled' })).toEqual([]);
  });
});
