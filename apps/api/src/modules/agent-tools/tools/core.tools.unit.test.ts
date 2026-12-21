import { describe, expect, it } from 'vitest';
import { labelPlanData } from './core.tools.js';

describe('labelPlanData (MCP-1)', () => {
  it('labels every search hit as organization data with its record type', () => {
    const out = labelPlanData({
      q: 'leave',
      groups: {
        projects: [{ id: 'p1' }],
        tasks: [{ id: 't1' }],
        people: [{ id: 'm1' }],
        articles: [{ id: 'a1' }],
      },
    } as never);
    expect(out.source).toBe('plan-data');
    expect(out.groups.projects[0]).toMatchObject({
      source: 'plan-data',
      type: 'project',
      id: 'p1',
    });
    expect(out.groups.tasks[0]).toMatchObject({ source: 'plan-data', type: 'task' });
    expect(out.groups.people[0]).toMatchObject({ source: 'plan-data', type: 'person' });
    expect(out.groups.articles[0]).toMatchObject({ source: 'plan-data', type: 'knowledge_page' });
  });
});
