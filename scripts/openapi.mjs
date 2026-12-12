#!/usr/bin/env node
// Generates docs/api/openapi.json (OpenAPI 3.1) from the NestJS controllers.
//
//   node scripts/openapi.mjs          write docs/api/openapi.json (needs `pnpm --filter @plan/api build`: request schemas come from dist)
//   node scripts/openapi.mjs --check  fail when the committed file is out of date with the controllers
//
// The controllers are the source of truth. Routes, path parameters, the permission each route demands (any-of scopes) and
// the request body / query schemas (the zod schemas wired in through ZodPipe, converted with z.toJSONSchema) are read from
// them; nothing here is hand-written per endpoint. apps/api/src/openapi.drift.test.ts runs the route half of this in the unit suite.
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(root, 'docs/api/openapi.json');
const METHODS = ['Get', 'Post', 'Put', 'Patch', 'Delete'];

function controllerFiles(dir = join(root, 'apps/api/src')) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...controllerFiles(p));
    else if (e.name.endsWith('.controller.ts') && !e.name.includes('probe')) out.push(p);
  }
  return out.sort();
}

const str = (s) => s?.match(/['"`]([^'"`]*)['"`]/)?.[1];

/** Routes of one controller file, from its decorators (text only: no Nest boot, no database). */
export function parseController(file) {
  const src = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const classes = [...src.matchAll(/@Controller\(([^)]*)\)/g)];
  const routes = [];
  for (const [ci, c] of classes.entries()) {
    const prefix = str(c[1]) ?? '';
    const from = c.index;
    const to = classes[ci + 1]?.index ?? src.length;
    const body = src.slice(from, to);
    const classHead = body.slice(0, body.search(/^export class/m));
    const re = new RegExp(`^  @(${METHODS.join('|')})\\(([^)]*)\\)`, 'gm');
    for (const m of body.matchAll(re)) {
      const start = m.index;
      // The decorators of this handler run until its method declaration; its parameters until `) {`.
      const rest = body.slice(start);
      const decl = rest.match(/^ {2}(?:async )?([A-Za-z0-9_]+)\(/m);
      const declIdx = rest.search(/^ {2}(?:async )?[A-Za-z0-9_]+\(/m);
      const afterDecl = rest.slice(declIdx);
      const paramsEnd = afterDecl.search(/\)\s*(?::[^{]+)?\{/);
      const head = rest.slice(0, declIdx) + classHead;
      const params = afterDecl.slice(0, Math.max(paramsEnd, 0));
      const scopes = [
        ...head.matchAll(/@Require(?:AnyScope|Permission|TaskScope)\(([^)]*)\)/g),
      ].flatMap((x) => [...x[1].matchAll(/['"]([a-z_.]+)['"]/g)].map((y) => y[1]));
      const access = /@Public\(\)/.test(head)
        ? 'public'
        : /@IdentityOnly\(\)/.test(head)
          ? 'identity'
          : /@SkipPermissionCheck\(/.test(head)
            ? 'authenticated'
            : scopes.length
              ? 'permission'
              : 'authenticated';
      routes.push({
        method: m[1].toLowerCase(),
        path: [prefix, str(m[2]) ?? ''].filter(Boolean).join('/'),
        handler: decl?.[1] ?? 'handler',
        file: relative(root, file).replace(/\\/g, '/'),
        status: Number(head.match(/@HttpCode\((\d+)\)/)?.[1] ?? (m[1] === 'Post' ? 201 : 200)),
        permissions: scopes,
        access,
        body: params.match(/@Body\(new ZodPipe\(([A-Za-z0-9_]+)\)/)?.[1] ?? null,
        query: params.match(/@Query\(new ZodPipe\(([A-Za-z0-9_]+)\)/)?.[1] ?? null,
      });
    }
  }
  return routes;
}

export function allRoutes() {
  return controllerFiles()
    .flatMap(parseController)
    .sort((a, b) => (a.path + a.method).localeCompare(b.path + b.method));
}

const oaPath = (p) => '/' + p.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
const tagOf = (p) => p.split('/')[0].replace(/:.*/, '') || 'root';

/** Where `name` comes from in `file`: its import specifier (`./x.schemas.js` or a workspace package). */
function importSpecifier(file, name) {
  const src = readFileSync(join(root, file), 'utf8').replace(/\r\n/g, '\n');
  for (const m of src.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['"]([^'"]+)['"]/g)) {
    const names = m[1].split(',').map(
      (x) =>
        x
          .trim()
          .replace(/^type\s+/, '')
          .split(/\s+as\s+/)[0],
    );
    if (names.includes(name)) return m[2];
  }
  return null;
}

async function schemaLoader() {
  const apiRequire = createRequire(join(root, 'apps/api/package.json'));
  const { z } = await import(pathToFileURL(apiRequire.resolve('zod')).href);
  const cache = new Map();
  return async (file, name) => {
    const spec = importSpecifier(file, name);
    if (!spec) return null;
    let url;
    if (spec.startsWith('.')) {
      const srcDir = dirname(join(root, file));
      const distDir = join(root, 'apps/api/dist', relative(join(root, 'apps/api/src'), srcDir));
      url = pathToFileURL(join(distDir, spec)).href;
    } else url = pathToFileURL(apiRequire.resolve(spec)).href;
    if (!cache.has(url)) cache.set(url, await import(url).catch(() => ({})));
    const schema = cache.get(url)[name];
    if (!schema) return null;
    try {
      const json = z.toJSONSchema(schema, { unrepresentable: 'any', io: 'input' });
      delete json.$schema;
      return json;
    } catch {
      return null;
    }
  };
}

export async function buildOpenApi({ withSchemas = true } = {}) {
  const routes = allRoutes();
  const load = withSchemas ? await schemaLoader() : async () => null;
  const paths = {};
  const tags = new Set();
  for (const r of routes) {
    const p = oaPath(r.path);
    const params = [...r.path.matchAll(/:([A-Za-z0-9_]+)/g)].map((m) => ({
      name: m[1],
      in: 'path',
      required: true,
      schema: { type: 'string', ...(/id$/i.test(m[1]) ? { format: 'uuid' } : {}) },
    }));
    const tag = tagOf(r.path);
    tags.add(tag);
    const op = {
      operationId: `${r.method}_${r.path.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')}`,
      summary: r.handler,
      tags: [tag],
      'x-source': r.file,
      'x-access': r.access,
      ...(r.permissions.length ? { 'x-required-permissions-any-of': r.permissions } : {}),
      parameters: [
        ...params,
        ...(r.access === 'public' || r.access === 'identity'
          ? []
          : [{ $ref: '#/components/parameters/OrgId' }]),
      ],
      responses: {
        [r.status]: { description: 'Success' },
        401: { $ref: '#/components/responses/Error' },
        403: { $ref: '#/components/responses/Error' },
        404: { $ref: '#/components/responses/Error' },
        ...(r.method !== 'get' ? { 409: { $ref: '#/components/responses/Error' } } : {}),
        ...(r.body || r.query ? { 422: { $ref: '#/components/responses/Error' } } : {}),
      },
      ...(r.access === 'public' ? { security: [] } : {}),
    };
    if (r.body) {
      const schema = await load(r.file, r.body);
      op.requestBody = {
        required: true,
        content: {
          'application/json': { schema: schema ?? { type: 'object' }, 'x-zod-schema': r.body },
        },
      };
    }
    if (r.query) {
      const schema = await load(r.file, r.query);
      for (const [name, s] of Object.entries(schema?.properties ?? {}))
        op.parameters.push({
          name,
          in: 'query',
          required: (schema.required ?? []).includes(name),
          schema: s,
        });
      if (!schema) op['x-query-schema'] = r.query;
    }
    (paths[p] ??= {})[r.method] = op;
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'PLAN API',
      version: '0.1.0',
      description:
        'Generated by scripts/openapi.mjs from the NestJS controllers (do not edit by hand). Every route except /health and the public invitation preview needs a bearer token (OIDC, audience plan-api); organization routes also need the X-Org-Id header. Errors are always { error: { code, message, details?, correlationId } }.',
    },
    servers: [{ url: '/api/v1' }],
    security: [{ bearerAuth: [] }],
    tags: [...tags].sort().map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      parameters: {
        OrgId: {
          name: 'X-Org-Id',
          in: 'header',
          required: true,
          description:
            'The organization the request acts in (the caller must hold an active membership there).',
          schema: { type: 'string', format: 'uuid' },
        },
      },
      responses: {
        Error: {
          description: 'Error',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['error'],
                properties: {
                  error: {
                    type: 'object',
                    required: ['code', 'message', 'correlationId'],
                    properties: {
                      code: { type: 'string' },
                      message: { type: 'string' },
                      details: {},
                      correlationId: { type: 'string' },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const doc = await buildOpenApi();
  const text = JSON.stringify(doc, null, 2) + '\n';
  if (process.argv.includes('--check')) {
    const current = existsSync(OUT) ? readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n') : '';
    if (current !== text) {
      console.error('docs/api/openapi.json is out of date: run `node scripts/openapi.mjs`');
      process.exit(1);
    }
    console.log('docs/api/openapi.json is up to date');
  } else {
    writeFileSync(OUT, text);
    const n = Object.values(doc.paths).reduce((a, p) => a + Object.keys(p).length, 0);
    console.log(`wrote ${relative(root, OUT)}: ${n} operations`);
  }
}
