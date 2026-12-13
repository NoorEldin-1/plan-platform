// Lints the provisioned Grafana dashboards: valid JSON, unique uid/panel ids, the provisioned datasource, and every
// plan_* metric used must be a metric the platform defines (names fixed in docs/plans/phase-4 contracts).
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'grafana', 'dashboards');
const KNOWN = new Set([
  'plan_http_requests_total',
  'plan_http_request_duration_seconds',
  'plan_http_request_duration_seconds_bucket',
  'plan_queue_oldest_job_age_seconds',
  'plan_publishing_jobs_stalled',
  'plan_social_token_failures_total',
  'plan_automation_runs_total',
  'plan_ai_requests_total',
  'plan_backup_last_success_timestamp_seconds',
  'plan_metrics_sample_failures_total',
]);
const errors = [];
const uids = new Set();
const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
if (files.length < 5) errors.push(`expected 5 dashboards, found ${files.length}`);
for (const file of files) {
  let d;
  try {
    d = JSON.parse(readFileSync(join(dir, file), 'utf8'));
  } catch (e) {
    errors.push(`${file}: invalid JSON (${e.message})`);
    continue;
  }
  if (!d.uid || uids.has(d.uid)) errors.push(`${file}: missing or duplicate uid`);
  uids.add(d.uid);
  if (!d.title) errors.push(`${file}: missing title`);
  if (!Array.isArray(d.panels) || d.panels.length === 0) errors.push(`${file}: no panels`);
  const ids = new Set();
  for (const p of d.panels ?? []) {
    if (ids.has(p.id)) errors.push(`${file}: duplicate panel id ${p.id}`);
    ids.add(p.id);
    if (!p.title) errors.push(`${file}: panel ${p.id} has no title`);
    if (p.datasource?.uid !== 'plan-prometheus')
      errors.push(`${file}: panel ${p.id} not on the provisioned datasource`);
    for (const t of p.targets ?? []) {
      if (!t.expr) errors.push(`${file}: panel ${p.id} has an empty query`);
      for (const m of (t.expr ?? '').match(/\bplan_[a-z_]+/g) ?? []) {
        if (!KNOWN.has(m)) errors.push(`${file}: panel ${p.id} uses unknown metric ${m}`);
      }
    }
  }
}
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`${files.length} dashboards OK`);
