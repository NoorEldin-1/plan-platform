// CI planner: decides which integration jobs and which E2E specs run for a pull request in FAST mode (draft PRs).
// FULL mode (non-draft PRs, pushes, tags, manual dispatch) never calls the narrowing logic: it runs everything.
// Whenever the mapping is unclear the plan falls back to running everything.
//
// Usage: node scripts/ci-plan.mjs <mode: fast|full> <runs> < changed-files.txt   (appends outputs to $GITHUB_OUTPUT)
import { appendFileSync, readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { basename, posix } from 'node:path';

const API_SHARDS = [1, 2, 3].map((i) => ({
  name: `api ${i}/3`,
  cmd: `pnpm exec turbo run test:int --filter=@plan/api -- --shard=${i}/3`,
}));
export const JOBS = {
  database: { name: 'database', cmd: 'pnpm exec turbo run test:int --filter=@plan/database' },
  worker: { name: 'worker', cmd: 'pnpm exec turbo run test:int --filter=@plan/worker' },
  packages: {
    name: 'packages',
    cmd: 'pnpm exec turbo run test:int --filter=@plan/notifications --filter=@plan/storage --filter=@plan/search --filter=@plan/testing',
  },
  acceptance: { name: 'acceptance', cmd: 'pnpm test:acceptance' },
};
// Same order as the full matrix in ci.yml.
const ALL_JOB_KEYS = ['database', 'api', 'worker', 'packages', 'acceptance'];
const jobsFor = (keys) =>
  ALL_JOB_KEYS.filter((k) => keys.has(k)).flatMap((k) => (k === 'api' ? API_SHARDS : [JOBS[k]]));

const isDoc = (f) =>
  /^(docs\/|design\/|\.superpowers\/)/.test(f) || /\.md$/.test(f) || f.startsWith('LICENSE');
const isUnitTest = (f) => /\.test\.tsx?$/.test(f) && !/\.int\.test\.tsx?$/.test(f);
// Files that can change the behaviour of every suite: run everything.
const isShared = (f) =>
  f.startsWith('.github/') ||
  f.startsWith('scripts/') ||
  f.startsWith('infrastructure/') ||
  f.startsWith('packages/database/prisma/') ||
  /(^|\/)(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|turbo\.json|tsconfig[^/]*\.json|\.nvmrc)$/.test(
    f,
  ) ||
  /^(vitest|playwright|eslint|prettier)[^/]*$/.test(f) ||
  /\.prisma$/.test(f);

/**
 * Files that change what the production packaging, the backup/recovery drill or the image scan check. A pull request
 * that touches none of them skips those three heavy jobs (about 11 minutes of the critical path); every push to main,
 * tag and manual run executes them anyway, so a regression still surfaces right after the merge.
 */
export const isInfra = (f) =>
  /^(infrastructure\/|scripts\/(deploy|security)\/|tests\/recovery\/|\.github\/|packages\/database\/prisma\/migrations\/)/.test(
    f,
  ) ||
  /(^|\/)(Dockerfile[^/]*|\.dockerignore|package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|next\.config\.[a-z]+)$/.test(
    f,
  ) ||
  /^(\.gitleaks\.toml|\.trivyignore|\.env\.[a-z.]*example)$/.test(f);

/** Integration plan: returns a Set of job keys, or 'all'. */
export function planIntegration(files) {
  const keys = new Set();
  for (const f of files) {
    if (isDoc(f) || (isUnitTest(f) && !f.startsWith('apps/api/'))) continue;
    if (isShared(f)) return 'all';
    if (f.startsWith('apps/web/') || f.startsWith('tests/e2e/')) continue; // covered by static + E2E
    // Acceptance imports the api/worker/database/notifications/testing code, so those changes select it too.
    if (f.startsWith('apps/api/')) ['api', 'acceptance'].forEach((k) => keys.add(k));
    else if (f.startsWith('apps/worker/')) ['worker', 'acceptance'].forEach((k) => keys.add(k));
    else if (f.startsWith('tests/acceptance/')) keys.add('acceptance');
    else if (f.startsWith('tests/security/'))
      continue; // the cross-tenant suite has its own CI job (`security`), run on every code change
    else if (f.startsWith('packages/database/'))
      ['database', 'api', 'worker', 'packages', 'acceptance'].forEach((k) => keys.add(k));
    else if (f.startsWith('packages/'))
      ['api', 'worker', 'packages', 'acceptance'].forEach((k) => keys.add(k));
    else return 'all'; // unknown location
  }
  return keys;
}

function listSpecs(dir) {
  const out = [];
  for (const e of existsSync(dir) ? readdirSync(dir) : []) {
    const p = posix.join(dir, e);
    if (statSync(p).isDirectory()) out.push(...listSpecs(p));
    else if (p.endsWith('.spec.ts')) out.push(p);
  }
  return out;
}

/** E2E plan: returns { specs: string[] } (possibly empty = nothing to run) or 'all'. */
export function planE2e(files, allSpecs, read = (p) => readFileSync(p, 'utf8')) {
  const specs = new Set();
  const routes = new Set();
  for (const f of files) {
    if (isDoc(f)) continue;
    if (isShared(f)) return 'all';
    if (f.startsWith('tests/e2e/')) {
      if (f.endsWith('.spec.ts')) {
        if (allSpecs.includes(f)) specs.add(f); // deleted specs are simply not run
      } else return 'all'; // shared helper, fixture or config
    } else if (f.startsWith('apps/web/')) {
      if (isUnitTest(f)) continue;
      const m = f.match(/^apps\/web\/src\/app\/(?:\([^/]+\)\/)?([^/]+)\/.+$/);
      // Only a concrete route folder is mappable. Layouts, nav, messages, components, ui, lib, config: everything.
      if (
        !m ||
        m[1].startsWith('[') ||
        m[1].startsWith('(') ||
        /^(layout|error|global-error|not-found|page)\./.test(m[1])
      )
        return 'all';
      routes.add(m[1]);
    } else if (
      /^packages\/(ui|validation|types|permissions|database|auth|storage)\//.test(f) ||
      f.startsWith('apps/api/') ||
      f.startsWith('apps/worker/')
    )
      return 'all'; // shared or runtime code the E2E stack runs
    else if (
      /^(tests\/(acceptance|security)|packages\/(notifications|testing|workflow-engine|social-connectors))\//.test(
        f,
      )
    )
      continue; // known to be covered by integration suites only
    else return 'all'; // unknown path (root infra, Dockerfile, .env, ...): unclear, run everything
  }
  for (const r of routes) {
    const re = new RegExp(`['"\`]/${r}(?:[/?'"\`#]|$)`);
    const hits = allSpecs.filter(
      (s) => basename(s, '.spec.ts').includes(r) || s.split('/').includes(r) || re.test(read(s)),
    );
    if (hits.length === 0) return 'all'; // route without a recognisable spec: unclear, run everything
    hits.forEach((h) => specs.add(h));
  }
  return { specs: [...specs].sort() };
}

export function plan(mode, files, allSpecs, runsInput = '1', read, event = 'pull_request') {
  const runs = `[${Array.from({ length: Number(runsInput) || 1 }, (_, i) => i + 1).join(',')}]`;
  const code = files.length === 0 || files.some((f) => !isDoc(f));
  const infra = code && (event !== 'pull_request' || files.length === 0 || files.some(isInfra));
  const full = {
    mode: 'full',
    code,
    infra,
    runs,
    integ: jobsFor(new Set(ALL_JOB_KEYS)),
    e2eRun: code,
    specs: [],
    shards: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    reason: 'full mode',
  };
  if (mode !== 'fast') return full;
  // Fast mode with an unknown change set (empty diff) also runs everything, on the full shard set: the whole suite
  // on 2 shards exceeds the job timeout.
  if (files.length === 0) return { ...full, mode: 'fast', reason: 'unknown change set' };
  const integ = planIntegration(files);
  const e2e = planE2e(files, allSpecs, read);
  const allE2e = e2e === 'all';
  const specs = allE2e ? [] : e2e.specs;
  const e2eRun = code && (allE2e || specs.length > 0);
  return {
    mode: 'fast',
    code,
    infra,
    runs: '[1]',
    integ: integ === 'all' ? jobsFor(new Set(ALL_JOB_KEYS)) : jobsFor(integ),
    e2eRun,
    specs,
    // All specs need the full shard set (the whole suite on 2 shards runs past the 30-minute job timeout);
    // a narrowed spec list fits in 2.
    shards: allE2e ? full.shards : [1, 2],
    reason: `integration ${integ === 'all' ? 'all' : [...integ].join(',') || 'none'}; e2e ${allE2e ? 'all specs' : `${specs.length} spec(s)`}`,
  };
}

if (process.argv[1] && process.argv[1].endsWith('ci-plan.mjs')) {
  const [mode, runsInput] = process.argv.slice(2);
  const files = readFileSync(0, 'utf8')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const p = plan(mode, files, listSpecs('tests/e2e'), runsInput, undefined, process.env.EVENT);
  const out = {
    mode: p.mode,
    code: String(p.code),
    infra: String(p.infra),
    runs: p.runs,
    integ_matrix: JSON.stringify({ include: p.integ }),
    integ_count: String(p.integ.length),
    e2e_run: String(p.e2eRun),
    e2e_specs: p.specs.join(' '),
    e2e_shards: JSON.stringify(p.shards),
    e2e_shard_count: String(p.shards.length),
  };
  const lines = Object.entries(out).map(([k, v]) => `${k}=${v}`);
  console.log(`plan (${p.reason}):\n${lines.join('\n')}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines.join('\n') + '\n');
}
