import { describe, expect, it } from 'vitest';
import { isRiskOverdue, riskScore, riskStats, riskZone } from './risks.scoring.js';

describe('risk scoring', () => {
  it('multiplies probability by impact over the whole 5x5 grid', () => {
    for (let p = 1; p <= 5; p++) for (let i = 1; i <= 5; i++) expect(riskScore(p, i)).toBe(p * i);
  });

  it('puts the zone boundaries at 8 and 15', () => {
    expect(riskZone(1)).toBe('low');
    expect(riskZone(7)).toBe('low');
    expect(riskZone(8)).toBe('med');
    expect(riskZone(14)).toBe('med');
    expect(riskZone(15)).toBe('high');
    expect(riskZone(25)).toBe('high');
  });

  it('is overdue only while open and past its date', () => {
    expect(isRiskOverdue({ status: 'open', dueDate: '2026-12-01' }, '2026-12-12')).toBe(true);
    expect(isRiskOverdue({ status: 'open', dueDate: '2026-12-12' }, '2026-12-12')).toBe(false);
    expect(isRiskOverdue({ status: 'closed', dueDate: '2026-12-01' }, '2026-12-12')).toBe(false);
    expect(isRiskOverdue({ status: 'open', dueDate: null }, '2026-12-12')).toBe(false);
  });

  it('summarises open, blocking, overdue and the top open score', () => {
    const stats = riskStats(
      [
        { status: 'open', score: 20, isBlocking: true, dueDate: '2026-12-01' },
        { status: 'open', score: 6, isBlocking: false, dueDate: null },
        { status: 'mitigated', score: 25, isBlocking: true, dueDate: '2026-11-01' },
        { status: 'closed', score: 25, isBlocking: false, dueDate: null },
      ],
      '2026-12-12',
    );
    expect(stats).toEqual({ open: 2, blocking: 1, overdue: 1, topScore: 20 });
    expect(riskStats([], '2026-12-12')).toEqual({ open: 0, blocking: 0, overdue: 0, topScore: 0 });
  });
});
