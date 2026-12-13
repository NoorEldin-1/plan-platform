// Generates the provisioned Grafana dashboards (JSON is committed; rerun to regenerate): node generate-dashboards.mjs
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'grafana', 'dashboards');
const DS = { type: 'prometheus', uid: 'plan-prometheus' };

function dashboard(uid, title, panels) {
  let id = 0;
  return {
    uid,
    title,
    tags: ['plan'],
    schemaVersion: 39,
    version: 1,
    editable: false,
    refresh: '30s',
    time: { from: 'now-6h', to: 'now' },
    templating: { list: [] },
    annotations: { list: [] },
    panels: panels.map((p, i) => ({
      id: ++id,
      type: p.type ?? 'timeseries',
      title: p.title,
      datasource: DS,
      gridPos: { h: 8, w: 12, x: (i % 2) * 12, y: Math.floor(i / 2) * 8 },
      fieldConfig: { defaults: { unit: p.unit ?? 'short' }, overrides: [] },
      targets: p.exprs.map(([expr, legend], n) => ({
        refId: String.fromCharCode(65 + n),
        datasource: DS,
        expr,
        legendFormat: legend ?? '',
      })),
    })),
  };
}

const dashboards = {
  'plan-api': dashboard('plan-api', 'PLAN / API', [
    {
      title: 'Requests per second by status',
      unit: 'reqps',
      exprs: [['sum by (status) (rate(plan_http_requests_total[5m]))', '{{status}}']],
    },
    {
      title: '5xx ratio',
      unit: 'percentunit',
      exprs: [
        [
          'sum(rate(plan_http_requests_total{status=~"5.."}[5m])) / clamp_min(sum(rate(plan_http_requests_total[5m])), 1e-9)',
          '5xx',
        ],
      ],
    },
    {
      title: 'Latency p95 by route',
      unit: 's',
      exprs: [
        [
          'histogram_quantile(0.95, sum by (le, route) (rate(plan_http_request_duration_seconds_bucket[5m])))',
          '{{route}}',
        ],
      ],
    },
    {
      title: 'Latency p50 / p99',
      unit: 's',
      exprs: [
        [
          'histogram_quantile(0.5, sum by (le) (rate(plan_http_request_duration_seconds_bucket[5m])))',
          'p50',
        ],
        [
          'histogram_quantile(0.99, sum by (le) (rate(plan_http_request_duration_seconds_bucket[5m])))',
          'p99',
        ],
      ],
    },
    {
      title: 'Event loop lag',
      unit: 's',
      exprs: [['nodejs_eventloop_lag_p99_seconds{job="plan-api"}', 'p99']],
    },
    {
      title: 'Memory (RSS)',
      unit: 'bytes',
      exprs: [['process_resident_memory_bytes{job="plan-api"}', 'rss']],
    },
  ]),
  'plan-worker': dashboard('plan-worker', 'PLAN / Worker and queues', [
    {
      title: 'Oldest waiting job age',
      unit: 's',
      exprs: [['plan_queue_oldest_job_age_seconds', '{{queue}}']],
    },
    { title: 'Worker up', exprs: [['up{job="plan-worker"}', 'up']] },
    {
      title: 'Event loop lag',
      unit: 's',
      exprs: [['nodejs_eventloop_lag_p99_seconds{job="plan-worker"}', 'p99']],
    },
    {
      title: 'Memory (RSS)',
      unit: 'bytes',
      exprs: [['process_resident_memory_bytes{job="plan-worker"}', 'rss']],
    },
  ]),
  'plan-publishing': dashboard('plan-publishing', 'PLAN / Publishing', [
    { title: 'Stalled publishing jobs', exprs: [['plan_publishing_jobs_stalled', 'stalled']] },
    {
      title: 'Social token failures (15m)',
      exprs: [['increase(plan_social_token_failures_total[15m])', 'failures']],
    },
    {
      title: 'Seconds since last successful backup',
      unit: 's',
      exprs: [['time() - plan_backup_last_success_timestamp_seconds', 'age']],
    },
  ]),
  'plan-automation': dashboard('plan-automation', 'PLAN / Automation', [
    {
      title: 'Automation runs per minute by status',
      exprs: [['sum by (status) (rate(plan_automation_runs_total[5m])) * 60', '{{status}}']],
    },
    {
      title: 'Failed run ratio',
      unit: 'percentunit',
      exprs: [
        [
          'sum(rate(plan_automation_runs_total{status="failed"}[15m])) / clamp_min(sum(rate(plan_automation_runs_total[15m])), 1e-9)',
          'failed',
        ],
      ],
    },
  ]),
  'plan-ai': dashboard('plan-ai', 'PLAN / AI gateway', [
    {
      title: 'AI requests per minute by outcome',
      exprs: [['sum by (outcome) (rate(plan_ai_requests_total[5m])) * 60', '{{outcome}}']],
    },
    {
      title: 'Unavailable / budget-exceeded ratio',
      unit: 'percentunit',
      exprs: [
        [
          'sum(rate(plan_ai_requests_total{outcome!="success"}[15m])) / clamp_min(sum(rate(plan_ai_requests_total[15m])), 1e-9)',
          'not ok',
        ],
      ],
    },
  ]),
};

for (const [name, json] of Object.entries(dashboards)) {
  writeFileSync(join(out, `${name}.json`), `${JSON.stringify(json, null, 2)}\n`);
}
