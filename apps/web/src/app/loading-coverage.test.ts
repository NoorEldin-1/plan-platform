import { existsSync, readdirSync, statSync } from 'node:fs';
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
        rel === '(shell)/approvals/page.tsx' // only redirects to the first tab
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
