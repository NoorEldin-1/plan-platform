# Performance

Task 4.9. Spec p.17 asks for deployment-specific targets, such as API response time and acceptable queue age,
measured against a representative dataset before release. Spec p.13 asks for tenant lists indexed by organization
and common filters, and for indexes on pending jobs and pending approvals that follow the query plans.

> **Status: work in progress.** The tooling is in place. The results and the final index set are added after the
> remaining Phase 4 features (AI, search, support access, automation UI, admin screens) have merged, so that every
> hot endpoint and table is covered.

## Targets

These are proposed values (Ruling 10), **pending owner decision R8**. They are stored once, in
[`tests/load/targets.json`](../tests/load/targets.json). The k6 thresholds and the queue-age check both read that
file, so the documented values and the asserted values cannot drift apart.

| Measure                                                                        | Target   |
| ------------------------------------------------------------------------------ | -------- |
| API p95, normal read requests (lists, detail, inbox, reports, dashboard)       | < 300 ms |
| API p95, normal write requests (task update, timer start/stop, approvals)      | < 600 ms |
| Queue age p95 (oldest waiting job: outbox queue, outbox table, publishing due) | < 30 s   |
| Failed requests                                                                | < 1 %    |

All values are measured on the representative dataset with a working-day mix of load. A GitHub-hosted runner runs
the database, the API and the worker side by side, so production hardware should be at least as fast.

## Representative dataset

`scripts/perf/seed.mjs` (SQL builder: `scripts/perf/seed-sql.mjs`) loads the dataset on top of the dev seed:

- **Organizations:** 5. Org A is the large one; Org B and three extra orgs are small.
- **Large org:** 500 members (60 load-test owners and 5 approvers among them), 2,000 projects, 200,000 tasks
  (status mix, subtasks, soft deletes, assignees), 1,000,000 audit/activity rows and 50,000 time entries.
- **Approvals:** 5,000 closed and 500 pending approval requests.
- **Publishing:** 2,000 published posts with 10,000 publishing jobs.
- **Automation:** 20 workflows with 20,000 runs.
- **Other history:** 100,000 notifications and 200,000 delivered outbox events.
- **Small orgs:** 25 members, 50 projects, 1,000 tasks, 20,000 audit rows and 1,000 time entries each.

The dataset is deterministic. Every id is `md5('perf:<kind>:<org>:<n>')`. No random values are used, and every
timestamp is an offset from one anchor date that the run records. Re-running the seed changes nothing. The k6
scripts compute the same ids, so they do not need to list rows first.

**Safety:** the seed refuses to run unless `PERF_SEED_ALLOW=1` is set. It also refuses when any of
`NODE_ENV`, `APP_ENV`, `PLAN_ENV` or `DEPLOY_ENV` says production, or when the database host is not loopback (a
remote host must be named again in `PERF_SEED_ALLOW_HOST`). It needs a superuser connection, because the bulk load
turns triggers off for its session. Unit tests cover these rules (`scripts/perf/perf.test.mjs`).

## Method

`node scripts/perf/run.mjs --scale=full` runs the whole measurement. The `perf.yml` workflow runs it **only on
GitHub-hosted runners**: start it by hand, or add the `perf` label to a pull request. Never run it against an
owner server. The run has these steps:

1. Start the dev compose stack with `scripts/perf/compose.perf.yml`, which adds `pg_stat_statements` and
   `auto_explain`. Every statement slower than 100 ms is logged with its EXPLAIN ANALYZE and BUFFERS output.
2. Migrate the database, run the dev seed, then load the performance dataset.
3. Start the API and the worker from their production builds.
4. Run k6 (`tests/load/main.js`) for 5 minutes. All scenarios run at the same time, at fixed arrival rates
   (iterations per second):
   - browse lists: projects, tasks, filtered tasks, my tasks, activity and notifications (5/s, 30 requests/s);
   - task updates with optimistic concurrency: detail + update (3/s);
   - approvals: submit (1/s), inbox + decide (1/s);
   - timer start, current and stop (0.5/s);
   - reports and the executive dashboard (0.25/s);
   - the publish queue (0.5/s);
   - the fix wave 2 screens: global search, my projects, daily report, blockers and project health (1/s, 5 requests/s).

   **Load model.** The large org has 500 members. At peak, assume half of them are active and each makes about one
   API call every 10 seconds: about 25 requests/s. The rates above give about 47 requests/s, 1.9 times that peak.
   `PERF_RATE_FACTOR` scales every rate for stress runs. Each k6 VU is its own load-test identity, so VU pools are
   fixed; if a pool is too small, k6 reports dropped iterations instead of silently applying less load. (The first
   runs used 42 closed-loop VUs with 1 s think time, about 85 requests/s; on a shared 4-vCPU runner that saturated
   the API's 10-connection pool, and even single-query endpoints queued for about 200 ms.)
5. During the load, sample the queue age every second from three sources: the worker's
   `plan_queue_oldest_job_age_seconds` gauge, the oldest undelivered outbox event, and the oldest due publishing
   job.
6. Run `EXPLAIN (ANALYZE, BUFFERS)` on the hot queries (`scripts/perf/queries.mjs`) as `plan_app` inside a tenant
   context, so row-level security is part of the plan. Collect the top statements from `pg_stat_statements`.
7. Write the results to `perf-results/` (uploaded as an artifact): `summary.md`, `summary.json`, `explain.md`,
   `pg-stat-statements.md` and `postgres.log`.

A miss on any k6 threshold or on the queue-age target fails the job.

**Before/after plans:** a labeled pull request runs the full dataset twice. The `indexed` run uses the migrated
schema. The `baseline` run is identical, except that it first drops the indexes of migration
`20261214000900_performance_indexes`.

The main CI pipeline only runs the tooling's unit tests and `k6 inspect` (job `perf-tooling`). A load run on the
representative dataset takes about 20 minutes, far over the 5-minute budget for the main pipeline.

## Index review

Migration `20261214000900_performance_indexes` adds indexes only. It changes no tables, policies or grants.
`packages/database/src/performance-indexes.int.test.ts` checks that each index exists and is valid, that row-level
security on the indexed tables is still forced, and that the planner can use each index for its query shape under
RLS.

Each index was chosen from the plans and `pg_stat_statements` of a full run (first evidence run: the dashboard and
activity numbers below were measured under the first, closed-loop load of 42 VUs).

- **`publishing_jobs_org_updated_idx`** `(organization_id, updated_at DESC, id)` for `GET /publishing/jobs`. No
  existing index served the default order, so each request read and sorted all of the org's jobs (7.3 ms, 10,000
  rows); the indexed plan reads one page (0.15 ms).
- **`tasks_subtask_counts_idx`** `(organization_id, parent_id, status) WHERE parent_id IS NOT NULL AND deleted_at IS
  NULL` for the subtask counts of every task page (task list, task detail). The `(organization_id, project_id,
  parent_id)` index cannot serve a query without the project, so each call scanned the org's tasks (about 6,000
  blocks, 150 ms mean under load).
- **`task_assignees_task_idx`** `(task_id)` for the assignees of a task page. Prisma loads the composite relation
  with one IN list per column; the primary key did not serve it and the planner chose a parallel sequential scan of
  all assignments (about 2,300 blocks, 90 ms mean under load).
**`audit_logs_project_ref_idx` and the generated `project_ref` column: the project activity feed.** `GET /projects/:id/activity` finds rows by resource OR by
`summary.projectId`, newest first. Without help the planner walks the org's whole audit log by date and filters (about
54,000 rows removed per page, 75 to 175 ms mean under load, the largest single consumer of database time). An
expression index on `summary #> '{projectId}'` is chosen by the planner for a superuser but **never under row-level
security**: the jsonb operators are not leakproof, so PostgreSQL may not evaluate them below the tenant policy, and
the index is unusable for `plan_app` (verified both ways). The fix that works under RLS is a stored generated `uuid`
column derived from `summary.projectId` with a partial index `(organization_id, project_ref, created_at DESC, id
DESC)`, and the activity query filtering on that column (uuid equality is leakproof). Verified locally as `plan_app`:
BitmapOr of the two indexes, about 10 ms cold instead of a 54,000-row walk. Adopted: the migration adds the column (one rewrite of `audit_logs`) and the index, ActivityService filters on
`project_ref`, and the migration test checks the derivation, tenant isolation and the plan under RLS.

Existing coverage, confirmed by reading the code (the plans will be attached with the results):

- **Pending jobs:** `outbox_events_pending_idx` / the claim function, `publishing_jobs_due_idx`,
  `workflow_runs_due_idx` and `report_schedules_due_idx`.
- **Pending approvals:** `approval_step_approvers (org, membership, status)` and
  `approval_request_steps (org, status, due_at)`.
- **Tenant lists:** tasks `(org, project, created_at, id)` and `(org, project, status)`; projects
  `(org, created_at, id)`; notifications `(org, recipient, created_at desc, id desc)`; audit
  `(org, created_at desc)`.

_Plans before/after: pending the full run (see Status)._

## N+1 review

The hot read paths load related rows in batches, not one query per row:

- **Task list:** people and counts, one query each.
- **Activity:** actor names, one query.
- **My tasks:** projects, one query.
- **Approvals inbox:** submitter names, one query.

`pg_stat_statements` call counts per request from the full run confirm this. _Results pending._

## Results

Completion runs after the W2 merges: three full runs on GitHub-hosted runners (full dataset, 5 minutes, about 48
requests/s each). Raw output: the `perf-results-indexed` artifacts of `perf.yml`.

| Run              | Reads p95 | Writes p95 | Queue age p95 | Failed | Reads target |
| ---------------- | --------- | ---------- | ------------- | ------ | ------------ |
| 1 (88bca5e)      | 256.5 ms  | 225.5 ms   | 0.9 s         | 0.00%  | met          |
| 2 (137ea48)      | 546.3 ms  | 624.4 ms   | 1.0 s         | 0.00%  | missed       |
| 3 (137ea48)      | 415.8 ms  | 409.2 ms   | 0.9 s         | 0.00%  | missed       |

Targets: reads < 300 ms, writes < 600 ms, queue age < 30 s, errors < 1% (proposed, R8). Queue age and errors are met in
every run; writes in two of three; **reads in one of three**. The spread between runs is large (same code in runs 2 and
3), so the runner contributes, but the misses are real and have one main cause:

- **Global search over tasks** is the most expensive statement of the whole run (run 3: 296 calls, 117 s in total,
  396 ms mean, 1.8 million blocks read). It matches `ILIKE '%q%'` on the code and title of every task of the
  organization (200,000 in the large org). An index cannot serve it: under row-level security PostgreSQL applies
  the tenant policy before any operator that is not leakproof, and `ILIKE` is not, so even a trigram index is not
  used. Its load (1 search per second) slows the other reads too.
- **Executive dashboard:** p95 1.45 s to 3.2 s across the runs; every iteration uses another owner identity, so the
  30-second cache rarely hits.

**Fix (open):** serve the task and project groups of global search from the search index (Meilisearch, feature flag
`search.meilisearch`), which already indexes knowledge documents per tenant, and keep the database path only for
small organizations or when the flag is off; then repeat the run. Until then a very large organization should expect
global search to take about half a second and to load the database noticeably.

The early run (before the W2 merges, no global search yet) gave reads 93 ms / writes 155 ms with the indexes and
611 ms / 625 ms without them.

## Status

- Targets are the proposed defaults, pending owner decision R8.
- Executive dashboard: computed results are cached per organization and visible scope for at most 30 s
  (`apps/api/src/modules/dashboards/dashboards.cache.ts`). Authorization is recomputed on every request and is part
  of the key; the organization's latest audit row is the version, so any audited write invalidates the entry.
- Completion pass: wave 2 scenario added and three full runs recorded (above). Open: global search through the search
  index for large organizations (reads target missed in two of three runs).

## Chat

`node scripts/perf/run.mjs --chat` (in `perf.yml`: start it by hand with "chat", or label a pull request) measures the chat
alone: 200 sockets of 60 people on two API instances, 200 channels holding 200,000 messages (100,000 of them in one), and
20 messages a second into 20 channels that everybody reads.

- **Steady, 2 minutes.** Every socket must get every message exactly once. Targets: delivery (press of "send" to arrival)
  p95 under 250 ms and p99 under 600 ms, sending p95 under 120 ms, a page of messages and the channel list p95 under 80 ms.
- **Failures, 2.5 minutes.** The same stream while access tokens live 45 seconds, each API instance is killed and started
  again, and Valkey restarts. The clients behave like the app. In the end no message may be lost, stored twice or out of
  order, and every client must show exactly what is stored.
