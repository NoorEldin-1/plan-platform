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
      if (rel === 'page.tsx' || rel.startsWith('(dev)/')) return false;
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
