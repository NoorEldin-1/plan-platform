import { describe, expect, it } from 'vitest';
import ar from '../../messages/ar.json';
import en from '../../messages/en.json';

type Tree = { [k: string]: string | Tree };

function flatten(t: Tree, prefix = ''): Record<string, string> {
  return Object.entries(t).reduce<Record<string, string>>((acc, [k, v]) => {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') acc[key] = v;
    else Object.assign(acc, flatten(v, key));
    return acc;
  }, {});
}

const E = flatten(en as Tree);
const A = flatten(ar as Tree);
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('message catalogs', () => {
  it('en and ar define exactly the same keys', () => {
    expect(Object.keys(A).sort()).toEqual(Object.keys(E).sort());
  });

  it('no message is empty', () => {
    for (const [k, v] of [...Object.entries(E), ...Object.entries(A)])
      expect(v.trim(), k).not.toBe('');
  });

  it('ICU placeholders match between languages', () => {
    for (const k of Object.keys(E)) expect(placeholders(A[k]!), k).toEqual(placeholders(E[k]!));
  });

  it('Arabic strings are actually translated (contain Arabic letters) except brand-only values', () => {
    const allowed = new Set(['gallery.eyebrow']);
    for (const [k, v] of Object.entries(A)) {
      if (allowed.has(k)) continue;
      expect(/[؀-ۿ]/.test(v), `${k}: ${v}`).toBe(true);
    }
  });
});
