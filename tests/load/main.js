/* global __ENV, open */
// PLAN load test (task 4.9). Runs against the representative dataset seeded by scripts/perf/seed.mjs, started by
// scripts/perf/run.mjs (perf.yml, GitHub-hosted runner only; never against an owner server).
//
// Scenarios (all at once, like a working day): browse lists, task updates, approvals (submit + decide), timer
// start/stop, reports + executive dashboard, publish queue. Thresholds are the documented targets in targets.json
// (proposed, pending owner decision R8): reads p95 < readP95Ms, writes p95 < writeP95Ms, error rate < maxErrorRate.
//
// Load model (docs/performance.md): open arrival rates, not closed loops. The large org has 500 members; at peak half
// of them are active and each makes about one API call every 10 s, i.e. ~25 requests/s. The rates below give about
// 47 requests/s (1.9x that peak); PERF_RATE_FACTOR scales them all (stress runs).
import { check, sleep } from 'k6';
import exec from 'k6/execution';
import { textSummary } from 'https://jslib.k6.io/k6-summary/0.0.2/index.js';
import { approverEmail, get, ownerEmail, pick, send } from './lib/api.js';
import { perfId, projectId, projectNo, taskId, taskNo } from './lib/ids.js';

const T = JSON.parse(open('./targets.json'));
const DURATION = __ENV.PERF_DURATION || '5m';
const RUN = __ENV.PERF_RUN_ID || 'local';
const FACTOR = Number(__ENV.PERF_RATE_FACTOR || 1);

const READS = [
  'projects list',
  'project tasks',
  'project tasks filtered',
  'task detail',
  'my tasks',
  'project activity',
  'notifications',
  'approvals inbox',
  'time current',
  'report run',
  'executive dashboard',
  'publishing jobs',
  'publishing schedules',
  'global search',
  'my projects',
  'daily report',
  'blockers',
  'project health',
];
const WRITES = ['task update', 'approval submit', 'approval decide', 'timer start', 'timer stop'];

/**
 * `rate` iterations per second for the whole run. Every VU is one load-test identity (k6 idInTest), so the VU pools
 * are fixed (maxVUs = preAllocatedVUs, 54 in total, within the 60 seeded owners); a pool that is too small shows up as
 * dropped_iterations in the summary instead of a silently lower load.
 */
const scenario = (fn, rate, vus) => ({
  executor: 'constant-arrival-rate',
  exec: fn,
  rate: Math.max(1, Math.round(rate * FACTOR * 100)),
  timeUnit: '100s',
  duration: DURATION,
  preAllocatedVUs: vus,
  maxVUs: vus,
});

export const options = {
  scenarios: {
    browse: scenario('browse', 5, 20), // 6 reads per iteration: 30 req/s
    tasks: scenario('taskUpdates', 3, 10), // read + write: 6 req/s
    approvals_submit: scenario('approvalSubmit', 1, 4),
    approvals_decide: scenario('approvalDecide', 1, 3), // 2 inbox reads + decide
    timer: scenario('timer', 0.5, 6), // start, current, stop
    reports: scenario('reports', 0.25, 4), // report + executive dashboard
    publish_queue: scenario('publishQueue', 0.5, 3), // 3 queue reads
    my_work: scenario('myWork', 1, 4), // fix wave 2 screens: 5 reads
  },
  thresholds: {
    [`http_req_duration{kind:read}`]: [`p(95)<${T.readP95Ms}`],
    [`http_req_duration{kind:write}`]: [`p(95)<${T.writeP95Ms}`],
    [`http_req_failed{kind:read}`]: [`rate<${T.maxErrorRate}`],
    [`http_req_failed{kind:write}`]: [`rate<${T.maxErrorRate}`],
    checks: [`rate>${1 - T.maxErrorRate}`],
    // Per-endpoint series, reported in the summary (always-true thresholds only make k6 keep the sub-metrics).
    ...Object.fromEntries(
      [...READS, ...WRITES].map((name) => [`http_req_duration{name:${name}}`, ['p(95)>=0']]),
    ),
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max', 'count'],
};

const seed = (salt = 0) => exec.vu.idInTest * 7919 + exec.vu.iterationInScenario * 104729 + salt;
const reported = {};
/** A 2xx check; the first failure per endpoint and VU is printed with its status and body (diagnosis in CI logs). */
const ok = (res, name) => {
  const pass = check(res, { [`${name} ok`]: (r) => r.status >= 200 && r.status < 300 });
  if (!pass && !reported[name]) {
    reported[name] = true;
    console.warn(`${name}: HTTP ${res.status} ${String(res.body).slice(0, 300)}`);
  }
  return pass;
};

export function browse() {
  const me = ownerEmail();
  const p = projectNo(seed());
  ok(get(me, '/projects?limit=25', 'projects list'), 'projects list');
  ok(get(me, `/projects/${projectId(p)}/tasks?limit=50`, 'project tasks'), 'project tasks');
  ok(
    get(
      me,
      `/projects/${projectId(p)}/tasks?limit=50&status=in_progress`,
      'project tasks filtered',
    ),
    'project tasks filtered',
  );
  ok(get(me, '/me/tasks', 'my tasks'), 'my tasks');
  ok(
    get(me, `/projects/${projectId(p)}/activity?limit=25`, 'project activity'),
    'project activity',
  );
  ok(get(me, '/notifications?limit=25', 'notifications'), 'notifications');
}

export function taskUpdates() {
  const me = ownerEmail();
  const s = seed();
  const p = projectNo(s);
  const id = taskId(p, taskNo(s));
  const res = get(me, `/tasks/${id}`, 'task detail');
  if (!ok(res, 'task detail')) return;
  const { version } = res.json();
  // 409 = another VU won the optimistic-concurrency race on the same task: a correct answer, not a failure.
  const upd = send(
    'PATCH',
    me,
    `/tasks/${id}`,
    { expectedVersion: version, title: `Perf task ${RUN} ${exec.vu.iterationInScenario}` },
    'task update',
    [200, 409],
  );
  check(upd, { 'task update ok': (r) => r.status === 200 || r.status === 409 });
}

export function approvalSubmit() {
  const me = ownerEmail();
  const res = send(
    'POST',
    me,
    '/approvals/requests',
    {
      templateKey: 'perf-generic',
      resourceType: 'perf_item',
      resourceId: perfId('k6-item', `${RUN}-${exec.vu.idInTest}-${exec.vu.iterationInScenario}`),
      resourceRevision: 1,
    },
    'approval submit',
  );
  ok(res, 'approval submit');
}

export function approvalDecide() {
  const me = approverEmail();
  // The seeded backlog (perf_seeded) is read as a whole; decisions only touch requests this run submitted.
  ok(get(me, '/approvals/inbox?limit=25', 'approvals inbox'), 'approvals inbox');
  const inbox = get(me, '/approvals/inbox?limit=25&resourceType=perf_item', 'approvals inbox');
  if (!ok(inbox, 'approvals inbox')) return;
  const item = pick(inbox.json().items ?? []);
  if (item) {
    // 409/422: another approver decided first (rule "any"); still a correct answer under concurrency.
    const res = send(
      'POST',
      me,
      `/approvals/requests/${item.request.id}/decisions`,
      {
        decision: 'approve',
        resourceRevision: item.request.resourceRevision,
        stepId: item.step.id,
      },
      'approval decide',
      [200, 201, 409, 422],
    );
    check(res, { 'approval decide ok': (r) => r.status < 500 });
  }
}

export function timer() {
  const me = ownerEmail();
  const s = seed();
  const p = projectNo(s);
  const start = send(
    'POST',
    me,
    '/time/start',
    { taskId: taskId(p, taskNo(s)), timeZone: 'UTC' },
    'timer start',
  );
  ok(start, 'timer start');
  sleep(2); // a running timer for a moment: the arrival rate paces everything else
  ok(get(me, '/time/current', 'time current'), 'time current');
  ok(send('POST', me, '/time/stop', {}, 'timer stop'), 'timer stop');
}

const REPORTS = ['projects_overview', 'task_throughput', 'time_by_period'];
export function reports() {
  const me = ownerEmail();
  const type = REPORTS[exec.vu.iterationInScenario % REPORTS.length];
  ok(get(me, `/reports/run?type=${type}`, 'report run'), 'report run');
  ok(get(me, '/dashboards/executive', 'executive dashboard'), 'executive dashboard');
}

export function publishQueue() {
  const me = ownerEmail();
  ok(get(me, '/publishing/jobs', 'publishing jobs'), 'publishing jobs');
  ok(get(me, '/publishing/jobs?attention=true', 'publishing jobs'), 'publishing jobs');
  ok(get(me, '/publishing/schedules', 'publishing schedules'), 'publishing schedules');
}

/** Fix wave 2 screens: global search, my projects, today's daily report, open blockers, one project's health. */
export function myWork() {
  const me = ownerEmail();
  const p = projectNo(seed(3));
  ok(get(me, `/search?q=${encodeURIComponent('project')}`, 'global search'), 'global search');
  ok(get(me, '/me/projects', 'my projects'), 'my projects');
  ok(get(me, '/daily-reports/mine', 'daily report'), 'daily report');
  ok(get(me, '/blockers', 'blockers'), 'blockers');
  ok(get(me, `/projects/${projectId(p)}/health`, 'project health'), 'project health');
}

export function handleSummary(data) {
  const out = __ENV.PERF_OUT_DIR || '.';
  return {
    stdout: textSummary(data, { indent: ' ', enableColors: false }),
    [`${out}/k6-summary.json`]: JSON.stringify(data, null, 2),
  };
}
