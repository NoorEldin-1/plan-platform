import { describe, expect, it } from 'vitest';
import {
  addStagesBody,
  extraStageCodes,
  placeSuggestions,
  suggestStagesByRules,
} from './extra-stages.js';

const stages = [
  { code: 'S7', name: 'Build', nameAr: 'التنفيذ' },
  { code: 'S8', name: 'Quality check', nameAr: 'فحص الجودة' },
  { code: 'S10', name: 'Handover', nameAr: 'التسليم' },
];
const ctx = {
  locale: 'en' as const,
  brief: 'A clinic app with online payment',
  stages,
  openCodes: ['S7', 'S8', 'S10'],
};

describe('extra stages', () => {
  it('suggests stages from the project words, all of them valid to add', () => {
    const items = suggestStagesByRules(ctx);
    const names = items.map((s) => s.name);
    expect(names).toContain('Payment setup and testing');
    expect(names).toContain('Security and privacy review');
    const body = { stages: items.map(({ reason: _reason, ...s }) => s) };
    expect(addStagesBody.safeParse(body).success).toBe(true);
  });
  it('writes the reason and the tasks in the asked language', () => {
    const [first] = suggestStagesByRules({ ...ctx, locale: 'ar' });
    expect(first!.reason).toMatch(/[\u0600-\u06FF]/);
    expect(first!.tasks[0]).toMatch(/[\u0600-\u06FF]/);
  });
  it('never repeats a stage and never places one in a closed phase', () => {
    const items = suggestStagesByRules(ctx);
    const again = placeSuggestions(items, {
      ...ctx,
      stages: [...stages, { code: 'X1', name: items[0]!.name, nameAr: items[0]!.nameAr }],
      openCodes: ['S10'],
    });
    expect(again.map((s) => s.name)).not.toContain(items[0]!.name);
    expect(new Set(again.map((s) => s.afterCode))).toEqual(new Set(['S10']));
    expect(placeSuggestions(items, { ...ctx, openCodes: [] })).toEqual([]);
  });
  it('numbers codes after the highest one used', () => {
    expect(extraStageCodes(['S1', 'X2'], 2)).toEqual(['X3', 'X4']);
    expect(extraStageCodes(['S1'], 1)).toEqual(['X1']);
  });
});
