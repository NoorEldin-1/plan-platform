import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { operations, type Operation } from './inventory/openapi.js';
import { tables } from './inventory/schema.js';
import { describeOutcome, type Outcome } from './ledger/expect.js';
import { BODY_OVERRIDES } from './ledger/bodies.js';
import { HTTP_LEDGER } from './ledger/http.js';
import { supportOutcome } from './ledger/support.js';
import { paramSource } from './ledger/params.js';
import { leakedIds } from './support/leaks.js';
import { crossTenantReferences } from './support/sweep.js';
import { urlOf } from './support/paths.js';
import { fixtureIds, seedOrgA, tenantIdSet, type Seeded } from './support/seed.js';
import { synthBody, synthQuery } from './support/synth.js';
import { bootWorld, PERSONAS, type Persona, type World } from './support/world.js';

/**
 * Spec p.17 "Organization and access" over EVERY operation of docs/api/openapi.json: each one is replayed as the four
 * callers of the matrix (see support/world.ts) against Org A's real ids, and must answer what ledger/http.ts says.
 * Any 2xx answer to a caller outside Org A must not carry a single Org A id it was not given.
 */
let w: World;
let seeded: Seeded;
let fixtures: Map<string, string>;
let orgAIds: Set<string>;
const results: {
  key: string;
  persona: Persona;
  status: number;
  expected: string;
  pass: boolean;
}[] = [];

const schema = tables();
const tenantTables = schema.filter((t) => t.tenant && t.hasId).map((t) => t.table);

beforeAll(async () => {
  w = await bootWorld();
  seeded = await seedOrgA(w);
  fixtures = await fixtureIds(w, w.fx.orgA.id, [...tenantTables, 'organizations']);
  orgAIds = await tenantIdSet(w, w.fx.orgA.id, tenantTables);
});

afterAll(async () => {
  // A machine-readable trace for triage (uploaded by the CI job): observed status per operation and caller.
  mkdirSync('results', { recursive: true });
  writeFileSync('results/http-matrix.json', JSON.stringify(results, null, 1));
  const byKey = new Map<string, Partial<Record<Persona, number>>>();
  for (const r of results) byKey.set(r.key, { ...byKey.get(r.key), [r.persona]: r.status });
  const failing = new Set(results.filter((r) => !r.pass).map((r) => r.key));
  writeFileSync(
    'results/http-observed.txt',
    [...byKey]
      .filter(([k]) => failing.has(k))
      .map(([k, s]) => `  '${k}': x(${PERSONAS.map((p) => s[p] ?? '?').join(', ')}),`)
      .join('\n'),
  );
  await w?.close();
});

const ORDER: Record<string, number> = { GET: 0, POST: 1, PUT: 1, PATCH: 1, DELETE: 2 };
const ops = operations().sort(
  (a, b) => ORDER[a.method]! - ORDER[b.method]! || a.key.localeCompare(b.key),
);

function idFor(table: string): string {
  if (table === 'organizations') return w.fx.orgA.id;
  if (table === 'users') return w.fx.orgA.users.owner.id;
  return fixtures.get(table) ?? `missing-fixture-${table}`;
}

function buildRequest(op: Operation): {
  path: string;
  body: unknown;
  query: Record<string, string>;
  sent: string;
} {
  let path = op.path;
  for (const p of op.pathParams) {
    const s = paramSource(op.path, p);
    if (!s) throw new Error(`no parameter rule for ${op.key} {${p}}`);
    const v = 'value' in s ? s.value : idFor(s.table);
    path = path.replace(`{${p}}`, encodeURIComponent(v));
  }
  const ctx = { opKey: op.key, idFor };
  const synth = synthBody(op, ctx);
  const extra = BODY_OVERRIDES[op.key]?.(idFor);
  const body = extra ? { ...(synth as Record<string, unknown> | undefined), ...extra } : synth;
  const query = synthQuery(op, ctx);
  return {
    path,
    body,
    query,
    sent: `${path} ${JSON.stringify(body ?? null)} ${JSON.stringify(query)}`,
  };
}

function matches(o: Outcome, status: number): boolean {
  if (typeof o === 'number') return status === o;
  if (o === 'own') return status < 500;
  if (o === 'denied') return status >= 400 && status < 500;
  return o.includes(status);
}

describe('seeding', () => {
  it('Org A was populated through the API without a failing step', () => {
    expect(seeded.failures).toEqual([]);
  });
});

describe.each(ops)('$key', (op) => {
  const expectation = HTTP_LEDGER[op.key];

  it.each(PERSONAS)('%s', async (persona) => {
    expect(expectation, `no ledger line for ${op.key}`).toBeDefined();
    const missing = op.pathParams
      .map((p) => paramSource(op.path, p))
      .filter(
        (s) =>
          s &&
          'table' in s &&
          !['organizations', 'users'].includes(s.table) &&
          !fixtures.has(s.table),
      )
      .map((s) => (s as { table: string }).table);
    expect(missing, 'Org A has no row to aim at: extend support/seed.ts').toEqual([]);

    const req = buildRequest(op);
    const client = w.persona(persona);
    const res = await client.request(op.method, urlOf(req.path), {
      ...(req.body !== undefined ? { body: req.body } : {}),
      query: req.query,
      headers: { 'x-request-id': randomUUID() },
    });
    const want = expectation![persona];
    const pass = matches(want, res.status);
    results.push({
      key: op.key,
      persona,
      status: res.status,
      expected: describeOutcome(want),
      pass,
    });
    expect(
      res.status,
      `${persona} ${op.method} ${req.path} expected ${describeOutcome(want)}: ${res.text.slice(0, 300)}`,
    ).toSatisfy((s: number) => matches(want, s));

    // Nothing of Org A in a successful answer to anybody outside Org A.
    if (persona !== 'noPermission' && res.status >= 200 && res.status < 300) {
      expect(leakedIds(res.text, orgAIds, req.sent), `Org A ids in the answer`).toEqual([]);
    }
  });
});

/** The fifth caller: a platform operator whose grant covers the audit log only (see ledger/support.ts). */
describe('support operator with a grant for audit.read', () => {
  beforeAll(() => w.grantSupport());
  it.each(ops.map((o) => [o.key, o] as const))('%s', async (key, op) => {
    const req = buildRequest(op);
    const res = await w.operator().request(op.method, urlOf(req.path), {
      ...(req.body !== undefined ? { body: req.body } : {}),
      query: req.query,
    });
    const want = supportOutcome(key);
    expect(
      res.status,
      `support ${op.method} ${req.path} expected ${describeOutcome(want)}: ${res.text.slice(0, 300)}`,
    ).toSatisfy((s: number) => matches(want, s));
  });
});

/**
 * The portal answers STAFF_ONLY to every staff caller above, so the cross-tenant case that matters there is a CLIENT of
 * Org B, in Org B, aiming at Org A's portal ids: it must get 404 and nothing of Org A.
 */
describe('portal: a client of Org B', () => {
  const portalOps = ops.filter((o) => o.path.startsWith('/portal/') && o.pathParams.length > 0);
  it.each(portalOps.map((o) => [o.key, o] as const))('%s', async (_key, op) => {
    const req = buildRequest(op);
    const res = await w
      .as(w.fx.orgB.users.client, w.fx.orgB.id)
      .request(op.method, urlOf(req.path), {
        ...(req.body !== undefined ? { body: req.body } : {}),
        query: req.query,
      });
    expect(res.status, `${op.method} ${req.path}: ${res.text.slice(0, 300)}`).toBe(404);
    expect(leakedIds(res.text, orgAIds, req.sent)).toEqual([]);
  });
});

describe('after the whole matrix', () => {
  it('no row of any tenant references a row of another tenant (IDOR writes)', async () => {
    expect(await crossTenantReferences(w)).toEqual([]);
  });
});
