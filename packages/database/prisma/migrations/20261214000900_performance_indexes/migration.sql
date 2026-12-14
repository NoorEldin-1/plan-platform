-- Task 4.9: indexes from the query-plan review of the hot list / filter / dashboard / queue queries against a
-- representative dataset (the measurements and tooling are in draft PR #44, not in this repository yet). Indexes plus one
-- generated column on audit_logs; no policy or grant changes, so row-level security is untouched (migration test:
-- performance-indexes.int.test).
--
-- LOCKING AND FAILURE BEHAVIOUR (read before deploying to a large database)
--   * Every statement below needs a table lock: CREATE INDEX takes SHARE (blocks writes, not reads) and the generated
--     column takes ACCESS EXCLUSIVE and rewrites audit_logs. The deploy runs this while the previous release still
--     serves, so a lock queue behind a long transaction would stall every write of the app.
--   * lock_timeout makes a statement GIVE UP after 5 s of waiting for its lock instead of queueing behind (and blocking)
--     other sessions. It bounds the wait, not the work: once the lock is held, the rewrite/build runs to completion.
--     On a large audit_logs, deploy in a quiet period; the rewrite time grows with the row count.
--   * If the timeout fires the migration aborts. The script is one multi-statement query, so it is applied as a whole or
--     not at all. The running release is untouched (the deploy stops before starting the new stack), and the migration is
--     left recorded as "started, not finished", which check-migrations.mjs refuses. To retry (docs/deployment.md,
--     "Performance indexes: lock timeout, retry, reversal"): mark it rolled back, then deploy again.
--   * Every object is created IF NOT EXISTS, so a retry after a partial application is safe too.
SET lock_timeout = '5s';

-- GET /publishing/jobs (default order: most recently updated first). No existing index serves
-- ORDER BY updated_at DESC, so every request read and sorted all of the organization's jobs.
CREATE INDEX IF NOT EXISTS "publishing_jobs_org_updated_idx" ON "publishing_jobs" ("organization_id", "updated_at" DESC, "id");

-- Subtask counts of a task page (task list and task detail): COUNT(*) ... WHERE organization_id = $1 AND parent_id IN
-- (...) AND deleted_at IS NULL GROUP BY parent_id, status. The existing (organization_id, project_id, parent_id) index
-- cannot be used without the project, so each call scanned the organization's tasks (~6,000 blocks, 150 ms mean under
-- load). Partial: only subtasks that are not deleted, a small fraction of the table; it also covers the GROUP BY.
CREATE INDEX IF NOT EXISTS "tasks_subtask_counts_idx" ON "tasks" ("organization_id", "parent_id", "status")
  WHERE "parent_id" IS NOT NULL AND "deleted_at" IS NULL;

-- Assignees of a page of tasks: Prisma loads the (organization_id, project_id, task_id) relation with one IN list per
-- column, which the primary key (organization_id, task_id, membership_id) did not serve, so the planner fell back to a
-- parallel sequential scan of all assignments (~2,300 blocks, ~90 ms mean under load) on every task list.
CREATE INDEX IF NOT EXISTS "task_assignees_task_idx" ON "task_assignees" ("task_id");

-- GET /projects/:id/activity: rows of the project itself OR rows whose summary.projectId is the project, newest first.
-- An expression index on summary->'projectId' is never used under RLS: the jsonb operators are not leakproof, so the
-- planner may not evaluate them below the tenant policy, and each page walked the organization's whole audit log by
-- date (~54,000 rows removed, 75-175 ms under load). A stored uuid column derived from summary.projectId turns the
-- filter into a (leakproof) uuid equality that the index below serves. NULL unless projectId is a well-formed uuid.
-- Adding a stored generated column rewrites audit_logs once (append-only rows are copied, no trigger fires).
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "project_ref" uuid GENERATED ALWAYS AS (
  CASE WHEN ("summary" ->> 'projectId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       THEN ("summary" ->> 'projectId')::uuid END
) STORED;
CREATE INDEX IF NOT EXISTS "audit_logs_project_ref_idx" ON "audit_logs" ("organization_id", "project_ref", "created_at" DESC, "id" DESC)
  WHERE "project_ref" IS NOT NULL;

RESET lock_timeout;

-- MANUAL REVERSAL (never run by the tooling; the previous release works with or without these objects, so an image
-- rollback needs none of it). As plan_migrator, in this order:
--   DROP INDEX IF EXISTS audit_logs_project_ref_idx, tasks_subtask_counts_idx, task_assignees_task_idx,
--                        publishing_jobs_org_updated_idx;
--   ALTER TABLE audit_logs DROP COLUMN IF EXISTS project_ref;
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261214000900_performance_indexes';
-- The new release reads audit_logs.project_ref (activity feed), so roll the images back first.
