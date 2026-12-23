import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { expect } from '@playwright/test';
import { test } from '../fixtures';
import { ROUTES } from './routes';

/**
 * The matrix covers EVERY route: the inventory in routes.ts must equal the pages of the app directory, every sidebar
 * entry of nav.ts must be one of them, and every placeholder section the catch-all serves must be listed. Adding a
 * page (or a nav entry) without adding it to the matrix fails here.
 */
const APP = resolve(__dirname, '../../../apps/web/src/app');
const NAV = resolve(__dirname, '../../../apps/web/src/lib/nav.ts');

function pages(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...pages(p));
    else if (e === 'page.tsx') out.push(p);
  }
  return out;
}

/**
 * `(shell)/projects/[id]/board/page.tsx` -> `/projects/[id]/board`; the catch-all is not a route of its own, and an
 * optional catch-all (`chat/[[...channel]]`) is the page of its parent (`/chat`).
 */
function appRoutes(): string[] {
  return pages(APP)
    .map((p) =>
      relative(APP, p)
        .split(sep)
        .slice(0, -1)
        .filter((s) => !/^\(.*\)$/.test(s) && !s.startsWith('[[...')),
    )
    .filter((segs) => !segs.some((s) => s.startsWith('[...')))
    .map((segs) => '/' + segs.join('/'))
    .sort();
}

const matches = (template: string, path: string): boolean =>
  new RegExp('^' + template.replace(/\[[^\]]+\]/g, '[^/]+') + '$').test(path);

test('every page of the app is in the matrix, and nothing else', () => {
  const listed = ROUTES.filter((r) => !r.placeholder)
    .map((r) => r.template)
    .sort();
  expect(new Set(listed).size, 'no duplicate entries').toBe(listed.length);
  expect(listed).toEqual(appRoutes());
});

test('every sidebar entry of nav.ts opens a route of the matrix', () => {
  const src = readFileSync(NAV, 'utf8');
  const hrefs = [...src.matchAll(/href:\s*'([^']+)'/g)].map((m) => m[1]!);
  expect(hrefs.length).toBeGreaterThan(10);
  const templates = ROUTES.map((r) => r.template);
  expect(hrefs.filter((h) => !templates.some((t) => matches(t, h)))).toEqual([]);
});

test('every placeholder section of the catch-all is in the matrix', () => {
  const src = readFileSync(NAV, 'utf8');
  const block = src.slice(
    src.indexOf('PLACEHOLDER_ROUTE_PREFIXES'),
    src.indexOf('export function visibleNav'),
  );
  const explicit = [...block.matchAll(/^\s*'(\/[^']*)',?$/gm)].map((m) => m[1]!);
  expect(explicit.length).toBeGreaterThan(3);
  const templates = ROUTES.map((r) => r.template);
  // A placeholder prefix is covered when the matrix lists it or a real page lives inside that section.
  const uncovered = explicit.filter(
    (p) => !templates.some((t) => t === p || t.startsWith(p + '/')),
  );
  expect(uncovered).toEqual([]);
  // Flagged sidebar sections must be listed explicitly (as a page or a placeholder).
  const flagged = [...src.matchAll(/href:\s*'([^']+)'[^}]*?feature:\s*'([^']+)'/gs)].map(
    (m) => m[1]!,
  );
  expect(flagged.length).toBeGreaterThan(0);
  expect(flagged.filter((h) => !templates.includes(h))).toEqual([]);
});
