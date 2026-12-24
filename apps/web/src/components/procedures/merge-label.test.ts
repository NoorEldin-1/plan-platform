import { BUILTIN_PROCEDURES } from '@plan/validation';
import { createTranslator } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../../app/(shell)/projects/[id]/procedure/actions', () => ({}));
vi.mock('../../app/(shell)/knowledge/actions', () => ({}));
vi.mock('../files/actions', () => ({}));

const { mergeLabel } = await import('./stage-drawer');
const stages = BUILTIN_PROCEDURES.T2.definition.stages;
const byCode = (c: string) => stages.find((s) => s.code === c)!;
const tr = (locale: 'en' | 'ar') => {
  const t = createTranslator({
    locale,
    messages: locale === 'en' ? en : ar,
    namespace: 'procedures.tab',
  });
  return (k: string, v: Record<string, string>) => t(k as 'merge.S4', v);
};

describe('tailoring merge labels', () => {
  it('name the stages from the procedure definition, in Arabic', () => {
    const s10 = mergeLabel({ from: 'S10', to: 'internal_demo' }, stages, 'ar', tr('ar'));
    expect(s10).toBe(`دمج S10 ${byCode('S10').nameAr} في عرض داخلي — مشروع داخلي`);
    expect(s10).toContain('إثبات المفهوم مع العميل');
    const s4 = mergeLabel({ from: 'S4', to: 'S3' }, stages, 'ar', tr('ar'));
    expect(s4).toBe(`دمج S4 ${byCode('S4').nameAr} في S3 ${byCode('S3').nameAr} — موقع صغير`);
  });

  it('and in English', () => {
    expect(mergeLabel({ from: 'S10', to: 'internal_demo' }, stages, 'en', tr('en'))).toBe(
      `Merge S10 ${byCode('S10').name} into an internal demo — an internal project`,
    );
    expect(mergeLabel({ from: 'S4', to: 'S3' }, stages, 'en', tr('en'))).toBe(
      `Merge S4 ${byCode('S4').name} into S3 ${byCode('S3').name} — a small site`,
    );
  });

  it('follow a renamed stage in a custom procedure', () => {
    const custom = stages.map((s) => (s.code === 'S10' ? { ...s, nameAr: 'تجربة العميل' } : s));
    expect(mergeLabel({ from: 'S10', to: 'internal_demo' }, custom, 'ar', tr('ar'))).toContain(
      'S10 تجربة العميل',
    );
  });
});
