import { describe, expect, it } from 'vitest';
import { blankStage, nameOf, readyToAdd, rename } from './extra-stages-logic';

describe('extra stages drawer', () => {
  it('gives a written stage one name in both languages and a closing check', () => {
    const s = { ...blankStage('S7', 'o1'), tasks: [' Call the bank ', '', 'Sign'] };
    const named = { ...s, ...rename(s, 'Bank approval ', 'en') };
    const out = readyToAdd(named);
    expect(out).toMatchObject({ name: 'Bank approval', nameAr: 'Bank approval', afterCode: 'S7' });
    expect(out.criteria).toHaveLength(1);
    expect(out.tasks).toEqual(['Call the bank', 'Sign']);
    expect(out).not.toHaveProperty('picked');
    expect(out).not.toHaveProperty('reason');
  });
  it('renames a suggestion only in the language on screen', () => {
    const s = { ...blankStage('S7', 's1'), own: false, name: 'Training', nameAr: 'التدريب' };
    const next = { ...s, ...rename(s, 'تدريب الفريق', 'ar') };
    expect(nameOf(next, 'ar')).toBe('تدريب الفريق');
    expect(nameOf(next, 'en')).toBe('Training');
  });
});
