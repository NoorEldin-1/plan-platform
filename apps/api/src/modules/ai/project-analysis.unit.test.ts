import { describe, expect, it } from 'vitest';
import {
  analysisStatus,
  analyzeByRules,
  elapsedPercent,
  type ProjectFacts,
} from './project-analysis.rules.js';
import { parseAnalysis } from './project-analysis.service.js';

const facts = (over: Partial<ProjectFacts> = {}): ProjectFacts => ({
  title: 'Clinic site',
  projectStatus: 'active',
  today: '2026-06-15',
  startDate: '2026-06-01',
  targetDate: '2026-06-30',
  progress: 50,
  elapsed: 48,
  tasks: {
    total: 10,
    done: 5,
    overdue: [],
    blocked: [],
    unassigned: 0,
    withoutDueDate: 0,
    dueThisWeek: 2,
  },
  milestonesLate: [],
  risks: [],
  stage: { current: 'Build', next: 'Quality check', waiting: [] },
  ...over,
});

describe('project analysis', () => {
  it('decides the status from the facts', () => {
    expect(analysisStatus(facts())).toBe('on_track');
    expect(analysisStatus(facts({ progress: 20 }))).toBe('at_risk');
    expect(analysisStatus(facts({ today: '2026-07-02' }))).toBe('late');
    expect(analysisStatus(facts({ progress: 100, today: '2026-07-02' }))).toBe('done');
    const idle = { ...facts().tasks, done: 0 };
    expect(
      analysisStatus(facts({ progress: 0, elapsed: 0, today: '2026-06-01', tasks: idle })),
    ).toBe('not_started');
  });
  it('lists the longest delays first and at most three risks, blocking ones on top', () => {
    const risk = (title: string, score: number, blocking = false) => ({
      title,
      score,
      blocking,
      overdue: false,
      response: false,
    });
    const a = analyzeByRules(
      facts({
        tasks: {
          ...facts().tasks,
          unassigned: 3,
          overdue: [
            { code: 'P-1', title: 'Short', days: 1 },
            { code: 'P-2', title: 'Long', days: 9 },
          ],
        },
        risks: [risk('Low', 4), risk('High', 20), risk('Blocks', 6, true)],
      }),
      'en',
    );
    expect(a.risks.map((r) => r.title)).toEqual(['Blocks', 'High', 'Low']);
    expect(a.delays[0]).toContain('P-2');
    expect(a.nextSteps.length).toBeLessThanOrEqual(5);
  });
  it('writes Arabic when asked', () => {
    const a = analyzeByRules(facts(), 'ar');
    expect(a.headline).toMatch(/[\u0600-\u06FF]/);
    expect(a.summary).toContain('50%');
  });
  it('measures elapsed time inside the project dates', () => {
    expect(elapsedPercent('2026-01-01', '2026-01-11', '2026-01-06')).toBe(50);
    expect(elapsedPercent('2026-01-01', '2026-01-11', '2025-12-01')).toBe(0);
    expect(elapsedPercent('2026-01-01', '2026-01-01', '2026-01-01')).toBe(100);
  });
  it('reads a fenced model answer and refuses anything else', () => {
    const risks = Array.from({ length: 5 }, (_, i) => ({ title: `R${i}`, why: 'w', action: 'a' }));
    const answer = { headline: 'h', summary: 's', risks, nextSteps: ['n'] };
    const text = `\`\`\`json\n${JSON.stringify(answer)}\n\`\`\``;
    expect(parseAnalysis(text)?.risks).toHaveLength(3);
    // Seen from the live model: steps as objects, one unusable item, a stray brace at the end.
    const loose = { ...answer, delays: [null], nextSteps: [{ action: 'Close P-1' }, 7] };
    expect(parseAnalysis(`${JSON.stringify(loose)}}`)).toMatchObject({
      delays: [],
      nextSteps: ['Close P-1'],
    });
    expect(parseAnalysis('sorry')).toBeNull();
    expect(parseAnalysis('{"headline":""}')).toBeNull();
  });
});
