// Shared helpers of the performance tooling (task 4.9): the production guard, deterministic ids, the dataset scale
// profiles and the documented targets. Pure functions only (unit tested in lib.test.mjs); nothing here touches a
// database or the network.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/**
 * Proposed performance targets (Ruling 10: "deployment-specific" per spec p.17; pending owner decision R8). The single
 * source is tests/load/targets.json: the k6 thresholds read it too, and docs/performance.md documents it.
 */
export const TARGETS = Object.freeze(
  JSON.parse(readFileSync(new URL('../../tests/load/targets.json', import.meta.url), 'utf8')),
);

/** Same derivation as @plan/database seed-data `deterministicUuid`, so perf rows can reference the dev seed. */
export function deterministicUuid(name) {
  const h = createHash('sha1').update(`plan-seed:${name}`).digest('hex');
  const variant = ((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, '0');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(18, 20)}-${h.slice(20, 32)}`;
}

export const DEV_ORG_A = deterministicUuid('org:a');
export const DEV_ORG_B = deterministicUuid('org:b');
export const devRoleId = (orgId, key) => deterministicUuid(`role:${orgId}:${key}`);
export const devMembershipId = (orgId, userId) =>
  deterministicUuid(`membership:${orgId}:${userId}`);
export const DEV_OWNER_A_USER = deterministicUuid('user:ownerA');

/**
 * Dataset profiles. `full` is the representative dataset of the brief (5 orgs, one large org with 500 members,
 * 2k projects, 200k tasks, 1M audit/activity rows, 50k time entries, content, publishing jobs, approvals, automation
 * runs). `smoke` is the reduced dataset for a quick end-to-end check of the tooling itself.
 */
export const SCALES = Object.freeze({
  full: Object.freeze({
    large: {
      members: 500,
      projects: 2000,
      tasksPerProject: 100,
      auditRows: 1_000_000,
      timeEntries: 50_000,
      approvalsClosed: 5_000,
      approvalsPending: 500,
      contentPosts: 2_000,
      socialAccounts: 5,
      workflows: 20,
      workflowRuns: 20_000,
      notifications: 100_000,
      outboxEvents: 200_000,
    },
    small: {
      members: 25,
      projects: 50,
      tasksPerProject: 20,
      auditRows: 20_000,
      timeEntries: 1_000,
    },
  }),
  smoke: Object.freeze({
    large: {
      members: 80,
      projects: 100,
      tasksPerProject: 20,
      auditRows: 20_000,
      timeEntries: 2_000,
      approvalsClosed: 200,
      approvalsPending: 40,
      contentPosts: 100,
      socialAccounts: 2,
      workflows: 4,
      workflowRuns: 500,
      notifications: 2_000,
      outboxEvents: 2_000,
    },
    small: { members: 10, projects: 5, tasksPerProject: 10, auditRows: 500, timeEntries: 50 },
  }),
});

/** Load-test identities in the large org: member 1..VU_OWNERS hold `owner`, the next VU_APPROVERS `executive`. */
// One owner identity per k6 VU (k6 `exec.vu.idInTest` is unique across the whole test), so concurrent timers never
// collide on the one-live-timer rule; approvers are a separate small pool.
export const VU_OWNERS = 60;
export const VU_APPROVERS = 5;
export const PERF_PASSWORD = 'PerfPassw0rd!';
export const vuOwnerEmail = (i) => `perf-vu-${String(i).padStart(2, '0')}@orga.test`;
export const vuApproverEmail = (i) => `perf-approver-${String(i).padStart(2, '0')}@orga.test`;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const PROD = /^prod(uction)?$/i;

/**
 * The dataset seed and the load run are destructive to a database's contents and meaningless anywhere but a
 * throw-away stack. Refuses unless ALL hold:
 *   - PERF_SEED_ALLOW=1 is set explicitly (dev gate);
 *   - nothing says production (NODE_ENV, APP_ENV, PLAN_ENV, DEPLOY_ENV);
 *   - the database host is loopback (the GitHub-hosted runner or a developer's own compose stack). A non-loopback
 *     host must be named again, exactly, in PERF_SEED_ALLOW_HOST.
 * Returns the parsed URL on success, throws an Error naming the first failed rule otherwise.
 */
export function assertPerfAllowed(env, databaseUrl) {
  for (const name of ['NODE_ENV', 'APP_ENV', 'PLAN_ENV', 'DEPLOY_ENV']) {
    if (PROD.test(String(env[name] ?? '').trim()))
      throw new Error(`refusing: ${name}=${env[name]} (the perf dataset never runs in production)`);
  }
  if (env.PERF_SEED_ALLOW !== '1')
    throw new Error(
      'refusing: set PERF_SEED_ALLOW=1 to seed the performance dataset (dev/CI only)',
    );
  if (!databaseUrl) throw new Error('refusing: PERF_DATABASE_URL is not set');
  let url;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error('refusing: PERF_DATABASE_URL is not a valid URL');
  }
  if (!/^postgres(ql)?:$/.test(url.protocol))
    throw new Error('refusing: PERF_DATABASE_URL must be a postgres:// URL');
  const host = url.hostname.toLowerCase();
  if (!LOOPBACK.has(host) && env.PERF_SEED_ALLOW_HOST !== host)
    throw new Error(
      `refusing: database host "${host}" is not loopback (name it in PERF_SEED_ALLOW_HOST to override)`,
    );
  return url;
}

/** Nearest-rank percentile of a numeric sample (p in 0..100). Empty sample: 0. */
export function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

/** Parses Prometheus text exposition into [{name, labels, value}] (enough for gauges and counters). */
export function parsePrometheus(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{([^}]*)\})?\s+(\S+)/);
    if (!m) continue;
    const labels = {};
    for (const pair of (m[3] ?? '').matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g))
      labels[pair[1]] = pair[2];
    out.push({ name: m[1], labels, value: Number(m[4]) });
  }
  return out;
}
