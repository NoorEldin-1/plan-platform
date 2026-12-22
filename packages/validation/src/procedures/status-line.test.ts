import { describe, expect, it } from 'vitest';
import { buildStatusLine } from './status-line.js';

const input = {
  project: 'HRSD',
  progress: 75,
  current: { code: 'S7', name: 'Build', nameAr: 'البناء', track: 'backend' },
  next: { code: 'S8', name: 'Quality check', nameAr: 'فحص الجودة', due: '2027-02-01' },
  expectedClose: '2027-03-01',
  blockers: [],
};

describe('buildStatusLine', () => {
  it('matches the PDF example in English', () => {
    expect(buildStatusLine('en', input)).toBe(
      'HRSD is 75% complete. Current stage: S7 Build, backend track. Next: S8 Quality check by 2027-02-01. Expected close: 2027-03-01. Blockers: none.',
    );
  });
  it('has an Arabic equivalent', () => {
    expect(buildStatusLine('ar', input)).toBe(
      'مشروع HRSD مكتمل بنسبة 75%. المرحلة الحالية: S7 البناء، مسار backend. التالي: S8 فحص الجودة بحلول 2027-02-01. الإغلاق المتوقع: 2027-03-01. العوائق: لا يوجد.',
    );
  });
  it('leaves out a missing next date, says "not set" for a missing close date and lists blockers', () => {
    const s = {
      ...input,
      next: { ...input.next, due: null },
      expectedClose: null,
      blockers: ['G2 rejected'],
    };
    expect(buildStatusLine('en', s)).toBe(
      'HRSD is 75% complete. Current stage: S7 Build, backend track. Next: S8 Quality check. Expected close: not set. Blockers: G2 rejected.',
    );
    expect(buildStatusLine('ar', s)).toContain('التالي: S8 فحص الجودة.');
    expect(buildStatusLine('ar', s)).toContain('الإغلاق المتوقع: غير محدد.');
  });
});
