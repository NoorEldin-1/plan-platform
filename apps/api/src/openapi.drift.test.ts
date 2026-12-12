import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

// docs/api/openapi.json is generated from the controllers (node scripts/openapi.mjs). This keeps it honest: a route that
// is added, removed, re-pathed or re-permissioned without regenerating the document fails the unit suite.
const root = resolve(__dirname, '../../..');
interface Route {
  method: string;
  path: string;
  permissions: string[];
  access: string;
  body: string | null;
}
const gen = (await import(pathToFileURL(resolve(root, 'scripts/openapi.mjs')).href)) as {
  allRoutes(): Route[];
};
const doc = JSON.parse(readFileSync(resolve(root, 'docs/api/openapi.json'), 'utf8')) as {
  paths: Record<string, Record<string, Record<string, unknown>>>;
};
const oaPath = (p: string) => '/' + p.replace(/:([A-Za-z0-9_]+)/g, '{$1}');

describe('docs/api/openapi.json', () => {
  const routes = gen.allRoutes();

  it('documents every controller route, and nothing else', () => {
    const fromControllers = routes.map((r) => `${r.method} ${oaPath(r.path)}`).sort();
    const fromDocument = Object.entries(doc.paths)
      .flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m} ${p}`))
      .sort();
    expect(fromDocument).toEqual(fromControllers);
  });

  it('records the permission each route demands and how it is reached', () => {
    for (const r of routes) {
      const op = doc.paths[oaPath(r.path)]?.[r.method];
      expect(op?.['x-access'], `${r.method} ${r.path}`).toBe(r.access);
      expect(op?.['x-required-permissions-any-of'] ?? [], `${r.method} ${r.path}`).toEqual(
        r.permissions,
      );
      expect(Boolean(op?.requestBody), `${r.method} ${r.path} body`).toBe(Boolean(r.body));
    }
  });

  it('covers every Phase 2 area', () => {
    const tags = new Set(
      Object.values(doc.paths).flatMap((ops) =>
        Object.values(ops).flatMap((o) => o.tags as string[]),
      ),
    );
    for (const t of [
      'projects',
      'tasks',
      'approvals',
      'files',
      'comments',
      'notifications',
      'dashboards',
      'sprints',
      'risks',
      'saved-views',
      'audit-logs',
      'me',
    ])
      expect(tags.has(t), `tag ${t}`).toBe(true);
  });
});
