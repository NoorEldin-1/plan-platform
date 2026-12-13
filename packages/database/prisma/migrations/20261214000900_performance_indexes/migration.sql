-- Task 4.9: indexes from the query-plan review of the hot list / filter / dashboard / queue queries against the
-- representative dataset (scripts/perf, docs/performance.md has the plans before and after). Indexes only: no table,
-- column, policy or grant changes, so row-level security is untouched (migration test: performance-indexes.int.test).
--
-- GET /publishing/jobs (default order: most recently updated first). Without it the queue view sorts every job of
-- the organization on each request; with it the first page is an index scan that stops after the page.
CREATE INDEX "publishing_jobs_org_updated_idx" ON "publishing_jobs" ("organization_id", "updated_at" DESC, "id");
