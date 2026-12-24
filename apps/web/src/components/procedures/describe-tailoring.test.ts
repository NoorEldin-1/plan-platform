import { describe, expect, it, vi } from 'vitest';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../../app/(shell)/projects/[id]/procedure/actions', () => ({}));
vi.mock('../../app/(shell)/knowledge/actions', () => ({}));
vi.mock('../files/actions', () => ({}));

const { describeTailoring } = await import('./stage-drawer');

const tr =
  (m: typeof en) =>
  (key: string, values: Record<string, string> = {}) =>
    (m.procedures.tab[key as 'logInto'] as string).replace(/\{(\w+)\}/g, (_, k) => values[k] ?? '');

describe('describeTailoring', () => {
  it('names the internal-demo target instead of its raw key', () => {
    expect(describeTailoring({ from: 'S10', to: 'internal_demo' }, tr(ar))).toBe(
      'S10 في عرض داخلي',
    );
    expect(describeTailoring({ from: 'S10', to: 'internal_demo' }, tr(en))).toBe(
      'S10 into an internal demo',
    );
  });
  it('keeps stage-to-stage merges as codes', () => {
    expect(describeTailoring({ from: 'S4', to: 'S3' }, tr(en))).toBe('S4 into S3');
    expect(describeTailoring({ fromCode: 'X' }, tr(en))).toBe('+X');
    expect(describeTailoring(null, tr(en))).toBe('');
  });
});
