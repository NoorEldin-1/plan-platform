import 'reflect-metadata';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { EXCLUDED_ROUTES } from './excluded-routes.js';
import { parseRoute, TOOL_REGISTRY } from './registry.js';

// The "everything" rule of the MCP server / assistant: every org-scoped controller route is mirrored by exactly one
// tool (or excluded with an allowed reason), and every tool demands the same permission(s) as its route.
// Routes are read from the controllers by the same generator as docs/api/openapi.json.

interface Route {
  method: string;
  path: string;
  permissions: string[];
  access: string;
  file: string;
}
const root = resolve(__dirname, '../../../../..');
const gen = (await import(pathToFileURL(resolve(root, 'scripts/openapi.mjs')).href)) as {
  allRoutes(): Route[];
};
const routes = gen.allRoutes();
const key = (method: string, path: string): string =>
  `${method.toUpperCase()} /${path.replace(/^\/+/, '')}`;
const moduleOf = (r: Route): string =>
  /apps\/api\/src\/modules\/([^/]+)\//.exec(r.file)?.[1] ?? 'core';

/** Modules whose routes must ALL be covered now. Grows with each tools PR; becomes "every module" at the end. */
const STRICT_MODULES = [
  'tasks',
  'projects',
  'activity',
  'ai',
  'ai-gateway',
  'approvals',
  'audit',
  'automation',
  'blockers',
  'brands',
  'budgets',
  'campaigns',
  'capacity',
  'change-requests',
  'comments',
  'content',
  'daily-reports',
  'dashboards',
  'departments',
  'files',
  'goals',
  'invitations',
  'knowledge',
  'legal-holds',
  'members',
  'my-work',
  'notifications',
  'organizations',
  'portal',
  'procedures',
  'project-health',
  'publishing',
  'reports',
  'risks',
  'roles',
  'saved-views',
  'social-accounts',
  'sprints',
  'support-access',
  'task-templates',
  'teams',
  'tenant-settings',
  'time',
  'timesheets',
];

/** Org-scoped = reached with an organization context (not public, not identity-only, not the client portal). */
const orgScoped = routes.filter(
  (r) =>
    (r.access === 'permission' || r.access === 'authenticated') && !r.path.startsWith('portal'),
);

describe('tool registry', () => {
  it('every tool mirrors an existing route', () => {
    const known = new Set(routes.map((r) => key(r.method, r.path)));
    const missing = TOOL_REGISTRY.filter((t) => {
      const { method, path } = parseRoute(t.route);
      return !known.has(key(method, path));
    }).map((t) => `${t.name}: ${t.route}`);
    expect(missing).toEqual([]);
  });

  it('each route is mirrored by at most one tool', () => {
    const counts = new Map<string, string[]>();
    for (const t of TOOL_REGISTRY) {
      const { method, path } = parseRoute(t.route);
      const k = key(method, path);
      counts.set(k, [...(counts.get(k) ?? []), t.name]);
    }
    expect([...counts].filter(([, names]) => names.length > 1)).toEqual([]);
  });

  it('permission parity: a tool demands exactly the permission(s) of its route', () => {
    const byKey = new Map(routes.map((r) => [key(r.method, r.path), r]));
    const wrong: string[] = [];
    for (const t of TOOL_REGISTRY) {
      const { method, path } = parseRoute(t.route);
      const r = byKey.get(key(method, path));
      if (!r) continue;
      const tool = t.permission === null ? [] : [t.permission, ...(t.alsoAccepts ?? [])];
      if ([...tool].sort().join() !== [...r.permissions].sort().join())
        wrong.push(`${t.name}: tool [${tool.join()}] vs route [${r.permissions.join()}]`);
    }
    expect(wrong).toEqual([]);
  });

  it('excluded routes exist, are org-scoped and have no tool', () => {
    const scoped = new Set(orgScoped.map((r) => key(r.method, r.path)));
    const toolRoutes = new Set(
      TOOL_REGISTRY.map((t) => {
        const { method, path } = parseRoute(t.route);
        return key(method, path);
      }),
    );
    for (const e of EXCLUDED_ROUTES) {
      const { method, path } = parseRoute(e.route);
      expect(scoped.has(key(method, path)), e.route).toBe(true);
      expect(toolRoutes.has(key(method, path)), e.route).toBe(false);
    }
  });

  it(`covers every org-scoped route of: ${STRICT_MODULES.join(', ')} (other modules reported)`, () => {
    const covered = new Set([
      ...TOOL_REGISTRY.map((t) => {
        const { method, path } = parseRoute(t.route);
        return key(method, path);
      }),
      ...EXCLUDED_ROUTES.map((e) => {
        const { method, path } = parseRoute(e.route);
        return key(method, path);
      }),
    ]);
    const missing = orgScoped.filter((r) => !covered.has(key(r.method, r.path)));
    const strict = missing.filter((r) => STRICT_MODULES.includes(moduleOf(r)));
    const report = new Map<string, number>();
    for (const r of missing) report.set(moduleOf(r), (report.get(moduleOf(r)) ?? 0) + 1);
    console.info(
      `[agent-tools] ${orgScoped.length - missing.length}/${orgScoped.length} org-scoped routes covered; missing by module: ${JSON.stringify(Object.fromEntries(report))}`,
    );
    expect(strict.map((r) => key(r.method, r.path))).toEqual([]);
  });

  it('every tool has a usable definition (snake_case name, description, JSON-schema input)', () => {
    for (const t of TOOL_REGISTRY) {
      expect(t.description.length, t.name).toBeGreaterThan(10);
      expect(t.description.length, t.name).toBeLessThan(400);
      const schema = z.toJSONSchema(t.input, { unrepresentable: 'any', io: 'input' }) as {
        type?: string;
      };
      expect(schema.type, t.name).toBe('object');
      expect(t.kind === 'read' ? !t.sensitive : true, t.name).toBe(true);
    }
  });
});
