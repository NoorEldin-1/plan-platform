#!/usr/bin/env node
// Seeds the representative performance dataset (task 4.9) into a THROW-AWAY database.
//
//   PERF_SEED_ALLOW=1 PERF_DATABASE_URL=postgresql://plan:plan@localhost:5432/plan \
//     node scripts/perf/seed.mjs [--scale=full|smoke] [--anchor=yyyy-mm-dd]
//
// Run it after `pnpm db:migrate && pnpm db:seed` (it extends the dev seed's Org A into the large org). Needs a
// SUPERUSER connection: the bulk load runs with session_replication_role = replica. Dev-gated and production-refusing
// (see assertPerfAllowed in lib.mjs). Used by scripts/perf/run.mjs, which perf.yml runs on a GitHub-hosted runner.
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertPerfAllowed } from './lib.mjs';
import { buildSeedSteps, expectedCounts } from './seed-sql.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export function parseArgs(argv, today = new Date().toISOString().slice(0, 10)) {
  const get = (name, def) => {
    const hit = argv.find((a) => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : def;
  };
  return { scale: get('scale', 'full'), anchor: get('anchor', today) };
}

export async function seedPerfDataset({ env = process.env, scale, anchor, log = console.log }) {
  const url = assertPerfAllowed(env, env.PERF_DATABASE_URL);
  const issuer = env.OIDC_ISSUER ?? 'http://localhost:8080/realms/plan';
  const steps = buildSeedSteps({ scale, anchor, issuer });
  // pg is a dependency of @plan/database; resolve it from there (the repository root has no runtime deps).
  const pg = createRequire(join(root, 'packages/database/package.json'))('pg');
  const client = new pg.Client({
    connectionString: url.toString(),
    application_name: 'plan-perf-seed',
  });
  await client.connect();
  const timings = [];
  try {
    const { rows } = await client.query(
      'SELECT rolsuper FROM pg_roles WHERE rolname = current_user',
    );
    if (!rows[0]?.rolsuper) throw new Error('refusing: the perf seed needs a superuser connection');
    const org = await client.query(
      "SELECT count(*)::int AS n FROM organizations WHERE slug IN ('org-a', 'org-b')",
    );
    if (org.rows[0].n !== 2)
      throw new Error('the dev seed (Org A, Org B) is missing: run `pnpm db:seed` first');
    await client.query(
      "SET statement_timeout = 0; SET synchronous_commit = off; SET session_replication_role = 'replica'",
    );
    for (const { label, sql } of steps) {
      const t0 = Date.now();
      await client.query(sql);
      const ms = Date.now() - t0;
      timings.push({ label, ms });
      log(`[perf-seed] ${label}: ${(ms / 1000).toFixed(1)}s`);
    }
    await client.query("SET session_replication_role = 'origin'");
  } finally {
    await client.end();
  }
  return { scale, anchor, timings, expected: expectedCounts(scale) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  seedPerfDataset(args)
    .then((r) => console.log(`[perf-seed] done (${r.scale}, anchor ${r.anchor})`))
    .catch((err) => {
      console.error(`[perf-seed] ${err instanceof Error ? err.message : err}`);
      process.exitCode = 1;
    });
}
