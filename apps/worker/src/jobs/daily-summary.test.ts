import { describe, expect, it } from 'vitest';
import { summaryCopy } from './daily-summary.js';

describe('summaryCopy', () => {
  it('names only the parts that are not zero, in both languages', () => {
    expect(summaryCopy({ due_today: 2, overdue: 0, blocked: 1 })).toEqual({
      title: { en: 'Your day', ar: 'يومك' },
      body: { en: '2 tasks due today, 1 blocked', ar: '2 مهمة تستحق اليوم، 1 معطلة' },
    });
  });

  it('uses the singular for one task due today', () => {
    expect(summaryCopy({ due_today: 1, overdue: 3, blocked: 0 }).body.en).toBe(
      '1 task due today, 3 overdue',
    );
  });
});
