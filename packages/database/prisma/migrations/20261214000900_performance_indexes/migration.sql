-- Task 4.9: indexes from the query-plan review of the hot list / filter / dashboard / queue queries against the
-- representative dataset (scripts/perf; docs/performance.md has the plans before and after). Indexes plus one
-- generated column on audit_logs; no policy or grant changes, so row-level security is untouched (migration test:
-- performance-indexes.int.test).

-- GET /publishing/jobs (default order: most recently updated first). No existing index serves
-- ORDER BY updated_at DESC, so every request read and sorted all of the organization's jobs.
CREATE INDEX "publishing_jobs_org_updated_idx" ON "publishing_jobs" ("organization_id", "updated_at" DESC, "id");

-- Subtask counts of a task page (task list and task detail): COUNT(*) ... WHERE organization_id = $1 AND parent_id IN
-- (...) AND deleted_at IS NULL GROUP BY parent_id, status. The existing (organization_id, project_id, parent_id) index
-- cannot be used without the project, so each call scanned the organization's tasks (~6,000 blocks, 150 ms mean under
-- load). Partial: only subtasks that are not deleted, a small fraction of the table; it also covers the GROUP BY.
CREATE INDEX "tasks_subtask_counts_idx" ON "tasks" ("organization_id", "parent_id", "status")
  WHERE "parent_id" IS NOT NULL AND "deleted_at" IS NULL;

-- Assignees of a page of tasks: Prisma loads the (organization_id, project_id, task_id) relation with one IN list per
-- column, which the primary key (organization_id, task_id, membership_id) did not serve, so the planner fell back to a
-- parallel sequential scan of all assignments (~2,300 blocks, ~90 ms mean under load) on every task list.
CREATE INDEX "task_assignees_task_idx" ON "task_assignees" ("task_id");

-- GET /projects/:id/activity: rows of the project itself OR rows whose summary.projectId is the project, newest first.
-- An expression index on summary->'projectId' is never used under RLS: the jsonb operators are not leakproof, so the
-- planner may not evaluate them below the tenant policy, and each page walked the organization's whole audit log by
-- date (~54,000 rows removed, 75-175 ms under load). A stored uuid column derived from summary.projectId turns the
-- filter into a (leakproof) uuid equality that the index below serves. NULL unless projectId is a well-formed uuid.
-- Adding a stored generated column rewrites audit_logs once (append-only rows are copied, no trigger fires).
ALTER TABLE "audit_logs" ADD COLUMN "project_ref" uuid GENERATED ALWAYS AS (
  CASE WHEN ("summary" ->> 'projectId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       THEN ("summary" ->> 'projectId')::uuid END
) STORED;
CREATE INDEX "audit_logs_project_ref_idx" ON "audit_logs" ("organization_id", "project_ref", "created_at" DESC, "id" DESC)
  WHERE "project_ref" IS NOT NULL;
