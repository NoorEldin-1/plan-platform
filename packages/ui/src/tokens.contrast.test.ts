import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// WCAG 2.2 AA (4.5:1) for every text token on every surface and tint it can sit on, in both themes, at the token
// level. The reference (design/reference/plan-reference.html) must carry the same values, so a re-sync cannot
// reintroduce a failing tone.
const tokensCss = readFileSync(resolve(__dirname, 'styles/tokens.css'), 'utf8');
const referenceHtml = readFileSync(
  resolve(__dirname, '../../../design/reference/plan-reference.html'),
  'utf8',
);

function vars(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})\b/gi))
    out[m[1]!] = m[2]!.toLowerCase();
  return out;
}
function themes(source: string) {
  const light = vars(/:root\s*\{[\s\S]*?\n\s*\}/.exec(source)![0]);
  const dark = {
    ...light,
    ...vars(/\[data-theme=['"]dark['"]\]\s*\{[\s\S]*?\n\s*\}/.exec(source)![0]),
  };
  return { light, dark };
}
function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function ratio(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const TEXT = ['ink', 'ink-2', 'muted', 'green', 'amber', 'red', 'violet', 'blue', 'gray', 'teal'];
const SURFACES = ['bg', 'shell', 'surface', 'surface-2', 'surface-3'];
const TINTS = [
  'green-bg',
  'amber-bg',
  'red-bg',
  'violet-bg',
  'blue-bg',
  'gray-bg',
  'teal-bg',
  'brand-50',
  'brand-100',
];

describe.each([
  ['tokens.css', tokensCss],
  ['plan-reference.html', referenceHtml],
])('%s colour tokens', (_name, source) => {
  const t = themes(source);
  for (const theme of ['light', 'dark'] as const) {
    it(`${theme}: body tones pass 4.5:1 on every surface`, () => {
      const bad: string[] = [];
      for (const f of ['ink', 'ink-2', 'muted'])
        for (const b of [...SURFACES, ...TINTS]) {
          const r = ratio(t[theme][f]!, t[theme][b]!);
          if (r < 4.5) bad.push(`${f} on ${b}: ${r.toFixed(2)}`);
        }
      expect(bad).toEqual([]);
    });
    it(`${theme}: status tones pass 4.5:1 on their own tint and on every surface`, () => {
      const bad: string[] = [];
      for (const f of TEXT.filter((x) => !['ink', 'ink-2', 'muted'].includes(x))) {
        for (const b of [...SURFACES, `${f}-bg`]) {
          const r = ratio(t[theme][f]!, t[theme][b]!);
          if (r < 4.5) bad.push(`${f} on ${b}: ${r.toFixed(2)}`);
        }
      }
      expect(bad).toEqual([]);
    });
  }
});

describe('reference and @plan/ui tokens agree on every text tone', () => {
  const a = themes(tokensCss);
  const b = themes(referenceHtml);
  it.each(['light', 'dark'] as const)('%s', (theme) => {
    for (const k of [...TEXT, ...TINTS, ...SURFACES]) expect(a[theme][k], k).toBe(b[theme][k]);
  });
});
