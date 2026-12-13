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
4. Run k6 (`tests/load/main.js`) for 5 minutes. All scenarios run at the same time:
   - browse lists: projects, tasks, filtered tasks, my tasks, activity and notifications (20 VUs);
   - task updates with optimistic concurrency (8 VUs);
   - approvals: submit (3 VUs) and inbox + decide (2 VUs);
   - timer start, current and stop (5 VUs);
   - reports and the executive dashboard (2 VUs);
   - the publish queue (2 VUs).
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
activity numbers below are under load, 42 VUs).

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
- **`audit_logs_project_feed_idx`** `(organization_id, (summary #> '{projectId}'), created_at DESC, id DESC)` for
  `GET /projects/:id/activity`. Without it the planner walked the org's whole audit log by date and filtered (54,000
  rows removed per page, 175 ms mean). Prisma's parameters are inlined in the custom plan, so the JSON filter
  matches the expression.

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

_Pending the full run after the W2 merges._
