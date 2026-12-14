import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const APP = join(__dirname);

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return pages(full);
    return name === 'page.tsx' ? [full] : [];
  });
}

/** Every page that is not a route handler has a loading boundary at its own folder or an ancestor inside its group. */
describe('route loading boundaries', () => {
  const missing = pages(APP)
    .filter((page) => {
      // The dev gallery and the bare root redirect render instantly (no data fetch).
      const rel = relative(APP, page).replaceAll('\\', '/');
      // The catch-all must answer unknown URLs with a real HTTP 404, which a loading boundary would turn into 200.
      if (
        rel === 'page.tsx' ||
        rel.startsWith('(dev)/') ||
        rel.startsWith('(shell)/[...slug]/') ||
        rel === '(shell)/approvals/page.tsx' || // only redirects to the first tab
        rel === '(shell)/studio/page.tsx' || // only redirects
        rel === '(shell)/me/page.tsx' || // only redirects to my tasks
        rel === '(shell)/projects/[id]/page.tsx' || // only redirects to the overview
        rel === '(shell)/studio/accounts/callback/page.tsx' // OAuth return: redirects
      )
        return false;
      let dir = dirname(page);
      while (dir.length >= APP.length) {
        if (existsSync(join(dir, 'loading.tsx'))) return false;
        if (dir === APP) break;
        dir = dirname(dir);
      }
      return true;
    })
    .map((p) => relative(APP, p));

  it('leaves no page without a skeleton', () => {
    expect(missing).toEqual([]);
  });
});

/**
 * A loading boundary streams a skeleton first, so the response status is fixed at 200 before the page can call
 * notFound(). These segments validate their URL in a layout (real 404 status), which must therefore sit ABOVE any
 * boundary: the boundaries live below them.
 */
describe('real 404 status is kept for malformed URLs', () => {
  it.each([
    '(shell)/loading.tsx',
    '(shell)/[...slug]/loading.tsx',
    '(shell)/executive/loading.tsx',
    '(shell)/approvals/loading.tsx',
  ])('has no %s', (file) => {
    expect(existsSync(join(APP, file))).toBe(false);
  });
});

/**
 * A layout that answers an unknown record with a real HTTP 404 (lib/hard-404.ts, or a malformed id) only works while no
 * loading boundary sits ABOVE it: the boundary streams its skeleton, and with it the status line, before the layout
 * has finished. This is what puts the list pages of such a section into their own `(list)` group.
 */
describe('layouts that answer 404 have no loading boundary above them', () => {
  function layouts(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) return layouts(full);
      return name === 'layout.tsx' ? [full] : [];
    });
  }
  const offenders = layouts(APP)
    .filter((l) => /notFoundOnDocumentLoad|notFound\(\)/.test(readFileSync(l, 'utf8')))
    .flatMap((l) => {
      const found: string[] = [];
      for (let dir = dirname(dirname(l)); dir.length >= APP.length; dir = dirname(dir)) {
        if (existsSync(join(dir, 'loading.tsx')))
          found.push(`${relative(APP, l)} <- ${relative(APP, dir) || '.'}`);
        if (dir === APP) break;
      }
      return found;
    });

  it('finds the 404 layouts at all', () => {
    expect(
      layouts(APP).filter((l) => /notFoundOnDocumentLoad/.test(readFileSync(l, 'utf8'))).length,
    ).toBeGreaterThanOrEqual(13);
  });

  it('has no loading.tsx in any ancestor folder', () => {
    expect(offenders).toEqual([]);
  });
});
