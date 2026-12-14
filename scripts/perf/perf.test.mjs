// Unit tests of the performance tooling (task 4.9). Run: node --test scripts/perf/*.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { perfIndexNames } from './indexes.mjs';
import {
  DEV_ORG_A,
  SCALES,
  TARGETS,
  VU_APPROVERS,
  VU_OWNERS,
  assertPerfAllowed,
  deterministicUuid,
  parsePrometheus,
  percentile,
} from './lib.mjs';
import { HOT_QUERIES } from './queries.mjs';
import { parseArgs } from './seed.mjs';
import { PERF_ORGS, buildSeedSteps, expectedCounts } from './seed-sql.mjs';

const LOCAL = 'postgresql://postgres:postgres_dev@localhost:5432/plan';
const allowed = { PERF_SEED_ALLOW: '1' };

describe('assertPerfAllowed (dev gate, refuses production)', () => {
  it('accepts an explicitly allowed loopback database', () => {
    assert.equal(assertPerfAllowed(allowed, LOCAL).hostname, 'localhost');
    assert.ok(assertPerfAllowed(allowed, 'postgres://u:p@127.0.0.1:5432/plan'));
    assert.ok(assertPerfAllowed(allowed, 'postgres://u:p@[::1]:5432/plan'));
  });

  it('refuses without the explicit opt-in', () => {
    assert.throws(() => assertPerfAllowed({}, LOCAL), /PERF_SEED_ALLOW=1/);
    assert.throws(() => assertPerfAllowed({ PERF_SEED_ALLOW: 'true' }, LOCAL), /PERF_SEED_ALLOW=1/);
  });

  for (const name of ['NODE_ENV', 'APP_ENV', 'PLAN_ENV', 'DEPLOY_ENV'])
    for (const value of ['production', 'Production', 'prod', ' PROD '])
      it(`refuses when ${name}=${JSON.stringify(value)}, even when allowed`, () => {
        assert.throws(
          () => assertPerfAllowed({ ...allowed, [name]: value }, LOCAL),
          /never runs in production/,
        );
      });

  it('refuses a remote database host unless named exactly', () => {
    const remote = 'postgresql://plan:secret@db.example.com:5432/plan';
    assert.throws(() => assertPerfAllowed(allowed, remote), /not loopback/);
    assert.throws(
      () => assertPerfAllowed({ ...allowed, PERF_SEED_ALLOW_HOST: 'db.example' }, remote),
      /not loopback/,
    );
    assert.ok(assertPerfAllowed({ ...allowed, PERF_SEED_ALLOW_HOST: 'db.example.com' }, remote));
  });

  it('refuses a missing, malformed or non-postgres URL', () => {
    assert.throws(() => assertPerfAllowed(allowed, undefined), /not set/);
    assert.throws(() => assertPerfAllowed(allowed, 'not a url'), /valid URL/);
    assert.throws(() => assertPerfAllowed(allowed, 'mysql://localhost/plan'), /postgres/);
  });
});

describe('dataset', () => {
  it('derives the dev seed ids (same algorithm as @plan/database seed-data)', () => {
    // The realm-plan.json user ownerA@orga.test carries the dev seed id of user:ownerA as its Keycloak id.
    const realm = JSON.parse(
      readFileSync(new URL('../../infrastructure/keycloak/realm-plan.json', import.meta.url)),
    );
    const ownerA = realm.users.find((u) => u.username === 'ownerA@orga.test');
    assert.equal(deterministicUuid('user:ownerA'), ownerA.id);
    assert.match(DEV_ORG_A, /^[0-9a-f-]{36}$/);
  });

  it('full scale is the representative dataset of the brief', () => {
    const c = expectedCounts('full');
    assert.equal(PERF_ORGS.length, 5);
    assert.equal(SCALES.full.large.members, 500);
    assert.equal(SCALES.full.large.projects, 2000);
    assert.equal(SCALES.full.large.projects * SCALES.full.large.tasksPerProject, 200_000);
    assert.equal(SCALES.full.large.auditRows, 1_000_000);
    assert.equal(SCALES.full.large.timeEntries, 50_000);
    assert.ok(c.tasks > 200_000 && c.auditRows > 1_000_000 && c.publishingJobs >= 10_000);
  });

  it('every scale has room for the load-test identities', () => {
    for (const s of Object.values(SCALES)) assert.ok(s.large.members > VU_OWNERS + VU_APPROVERS);
  });

  it('is deterministic: same input, same SQL', () => {
    const opts = {
      scale: 'full',
      anchor: '2026-12-01',
      issuer: 'http://localhost:8080/realms/plan',
    };
    assert.deepEqual(buildSeedSteps(opts), buildSeedSteps(opts));
    const sql = buildSeedSteps(opts)
      .map((s) => s.sql)
      .join('\n');
    assert.doesNotMatch(sql, /random\(|gen_random_uuid|now\(\)|clock_timestamp|CURRENT_DATE/i);
  });

  it('is re-runnable: every INSERT ignores rows that already exist', () => {
    const steps = buildSeedSteps({
      scale: 'smoke',
      anchor: '2026-12-01',
      issuer: 'http://x/realms/plan',
    });
    for (const { label, sql } of steps)
      for (const insert of sql.split(/;\s*(?=INSERT)/))
        if (/^\s*INSERT/i.test(insert)) assert.match(insert, /ON CONFLICT DO NOTHING\s*$/, label);
  });

  it('refuses bad input instead of building SQL from it', () => {
    const base = {
      scale: 'smoke',
      anchor: '2026-12-01',
      issuer: 'http://localhost:8080/realms/plan',
    };
    assert.throws(() => buildSeedSteps({ ...base, scale: 'huge' }), /unknown scale/);
    assert.throws(() => buildSeedSteps({ ...base, anchor: "2026-12-01'; DROP" }), /anchor/);
    assert.throws(() => buildSeedSteps({ ...base, anchor: '2026-13-45' }), /anchor/);
    assert.throws(() => buildSeedSteps({ ...base, issuer: "http://x/'" }), /issuer/);
  });

  it('parses CLI arguments with defaults', () => {
    assert.deepEqual(parseArgs([], '2026-12-13'), { scale: 'full', anchor: '2026-12-13' });
    assert.deepEqual(parseArgs(['--scale=smoke', '--anchor=2026-01-02'], 'x'), {
      scale: 'smoke',
      anchor: '2026-01-02',
    });
  });
});

describe('targets, statistics, plans', () => {
  it('records the proposed targets of Ruling 10, pending R8', () => {
    assert.equal(TARGETS.readP95Ms, 300);
    assert.equal(TARGETS.writeP95Ms, 600);
    assert.equal(TARGETS.queueAgeP95Seconds, 30);
    assert.match(TARGETS.status, /pending owner decision R8/);
  });

  it('nearest-rank percentile', () => {
    assert.equal(percentile([], 95), 0);
    assert.equal(percentile([5], 95), 5);
    const v = Array.from({ length: 100 }, (_, i) => i + 1);
    assert.equal(percentile(v, 95), 95);
    assert.equal(percentile(v.reverse(), 50), 50);
  });

  it('reads gauges from the Prometheus exposition', () => {
    const m = parsePrometheus(
      '# HELP x y\nplan_queue_oldest_job_age_seconds{queue="plan-perf:outbox"} 2.5\nother 1\n',
    );
    assert.deepEqual(m[0], {
      name: 'plan_queue_oldest_job_age_seconds',
      labels: { queue: 'plan-perf:outbox' },
      value: 2.5,
    });
    assert.equal(m.length, 2);
  });

  it('knows the indexes of the performance migration', () => {
    const names = perfIndexNames();
    assert.ok(names.length > 0);
    assert.ok(names.every((n) => /^[a-z0-9_]+$/.test(n)));
    assert.deepEqual(
      perfIndexNames('-- CREATE INDEX "no" ON x\nCREATE INDEX "yes" ON "t" ("a");'),
      ['yes'],
    );
  });

  it('hot queries are parameterised and named', () => {
    const ctx = {
      org: 'o',
      project: 'p',
      membership: 'm',
      pageTasks: ['t1', 't2'],
      approver: 'a',
      user: 'u',
      workflow: 'w',
    };
    for (const q of HOT_QUERIES) {
      const params = q.params(ctx);
      const max = Math.max(0, ...[...q.sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
      assert.equal(params.length, max, q.name);
      assert.ok(q.source && q.name);
    }
  });
});
