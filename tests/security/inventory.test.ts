import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { operations } from './inventory/openapi.js';
import { tables } from './inventory/schema.js';
import {
  ROOT,
  apiRunners,
  realtimeProducers,
  workerHandlerFactories,
  workerRuntimeJobs,
} from './inventory/sources.js';
import { BODY_OVERRIDES } from './ledger/bodies.js';
import { HTTP_LEDGER } from './ledger/http.js';
import { SUPPORT_LINES } from './ledger/support.js';
import { API_RUNNERS, OUTBOX_HANDLER_FACTORIES, WORKER_JOBS } from './ledger/jobs.js';
import { paramSource, PARAM_RULES } from './ledger/params.js';
import { REALTIME_PRODUCERS, REALTIME_TYPES } from './ledger/realtime.js';
import { EMPTY_AFTER_SEED, EXTRA_POLICIES, TABLE_LEDGER } from './ledger/tables.js';
import { synthBody, synthQuery } from './support/synth.js';
import { UNPREFIXED } from './support/paths.js';

/**
 * Completeness of the ledgers against the code, WITHOUT a database: this runs in the unit job, so an operation,
 * table, room producer or job added by any change fails fast with the exact entry to add. The runtime halves
 * (authorizer types, handler event types, observed realtime events, policies) are checked by the CI `security` job.
 */
const sorted = (a: Iterable<string>): string[] => [...a].sort();
const ops = operations();
const schema = tables();
const tableNames = new Set(schema.map((t) => t.table));
const tenantTables = new Set(schema.filter((t) => t.tenant).map((t) => t.table));

/** No tenant column, yet idFor() answers with Org A's own organization and Org A's owner. */
const GLOBAL_ID_TABLES = ['organizations', 'users'];

describe('HTTP inventory (docs/api/openapi.json)', () => {
  it('has a ledger line for every operation', () => {
    const missing = ops.filter((o) => !HTTP_LEDGER[o.key]).map((o) => o.key);
    expect(
      missing,
      'add these to ledger/http.ts (scripts/scaffold-http-ledger.ts prints defaults)',
    ).toEqual([]);
  });

  it('has no ledger line for an operation that does not exist', () => {
    const keys = new Set(ops.map((o) => o.key));
    expect(Object.keys(HTTP_LEDGER).filter((k) => !keys.has(k))).toEqual([]);
    expect(SUPPORT_LINES.filter((k) => !keys.has(k))).toEqual([]);
  });

  it('has no body override for an operation that does not exist', () => {
    const keys = new Set(ops.map((o) => o.key));
    expect(Object.keys(BODY_OVERRIDES).filter((k) => !keys.has(k))).toEqual([]);
  });

  it('is not empty (the document was found and parsed)', () => {
    expect(ops.length).toBeGreaterThan(300);
  });

  it('every path parameter says what it addresses, and tables are tenant tables', () => {
    const problems: string[] = [];
    for (const op of ops)
      for (const p of op.pathParams) {
        const s = paramSource(op.path, p);
        if (!s) problems.push(`${op.key} {${p}}: no rule in ledger/params.ts`);
        else if ('table' in s && !tenantTables.has(s.table) && !GLOBAL_ID_TABLES.includes(s.table))
          problems.push(`${op.key} {${p}}: ${s.table} is not a tenant table`);
      }
    expect(problems).toEqual([]);
  });

  it('every parameter rule is used', () => {
    const used = new Set<string>();
    for (const op of ops)
      for (const p of op.pathParams) {
        const end = op.path.indexOf(`{${p}}`) + p.length + 2;
        const prefix = op.path.slice(0, end);
        const rule = PARAM_RULES.find(([suffix]) => prefix.endsWith(suffix));
        if (rule) used.add(rule[0]);
      }
    expect(PARAM_RULES.map(([s]) => s).filter((s) => !used.has(s))).toEqual([]);
  });

  it('every UUID field of a body or query maps to a tenant table (IDOR probes)', () => {
    const unknown = new Set<string>();
    const bad: string[] = [];
    for (const op of ops) {
      const ctx = {
        opKey: op.key,
        unknown,
        idFor: (t: string) => {
          if (!tableNames.has(t)) bad.push(`${op.key}: unknown table ${t}`);
          return '00000000-0000-4000-8000-000000000000';
        },
      };
      synthBody(op, ctx);
      synthQuery(op, ctx);
    }
    expect(sorted(unknown), 'map these fields in ledger/fields.ts').toEqual([]);
    expect(bad).toEqual([]);
  });

  it('the unprefixed routes are exactly the ones the API excludes from /api/v1', () => {
    const setup = readFileSync(join(ROOT, 'apps/api/src/app.setup.ts'), 'utf8');
    const exclude = /exclude:\s*\[([^\]]*)\]/.exec(setup)?.[1] ?? '';
    const names = [...exclude.matchAll(/'([^']+)'/g)].map((m) => `/${m[1]}`);
    expect(sorted(names)).toEqual(sorted(UNPREFIXED));
  });
});

describe('table inventory (packages/database/prisma/schema.prisma)', () => {
  it('classifies every table, and only existing ones', () => {
    expect(sorted(tableNames)).toEqual(sorted(Object.keys(TABLE_LEDGER)));
  });

  it('a table is "tenant" exactly when it has organization_id', () => {
    const wrong = schema
      .filter((t) => t.table !== 'organizations')
      .filter((t) => (TABLE_LEDGER[t.table]?.kind === 'tenant') !== t.tenant)
      .map((t) => t.table);
    expect(wrong).toEqual([]);
  });

  it('acknowledged-empty tables and extra policies name real tables', () => {
    const names = [
      ...Object.keys(EMPTY_AFTER_SEED),
      ...Object.keys(EXTRA_POLICIES).map((k) => k.split('.')[0]!),
    ];
    expect(names.filter((n) => !tableNames.has(n))).toEqual([]);
  });
});

describe('realtime inventory', () => {
  it('lists every production call site that addresses a room', () => {
    expect(realtimeProducers()).toEqual(sorted(Object.keys(REALTIME_PRODUCERS)));
  });

  it('subscribable types point at tenant tables', () => {
    const bad = Object.entries(REALTIME_TYPES)
      .filter(([, v]) => !tenantTables.has(v.table) && !(v.staff && v.table === 'organizations'))
      .map(([k]) => k);
    expect(bad).toEqual([]);
  });
});

describe('job inventory', () => {
  it("lists every periodic job of the worker's runtime", () => {
    expect(workerRuntimeJobs()).toEqual(sorted(Object.keys(WORKER_JOBS)));
  });

  it('lists every outbox handler the worker registers', () => {
    expect(workerHandlerFactories()).toEqual(sorted(OUTBOX_HANDLER_FACTORIES));
  });

  it('lists every in-process runner of the API', () => {
    expect(apiRunners()).toEqual(sorted(Object.keys(API_RUNNERS)));
  });
});
