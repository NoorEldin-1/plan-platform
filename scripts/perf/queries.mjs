// The hot list / filter / dashboard / queue queries reviewed with EXPLAIN (ANALYZE, BUFFERS) by run.mjs (task 4.9).
// Each mirrors the predicates, ordering and limit of the statement the API or worker issues (Prisma), and runs as
// plan_app inside a tenant context, so row-level security takes part in the plan exactly as in production.
// Before/after plans of the index migration come from running this list without and with its indexes.
//
// ctx: { org, project, membership, user } — ids from the deterministic perf dataset (large org).

export const HOT_QUERIES = [
  {
    name: 'tasks: project list (default order)',
    source: 'GET /projects/:id/tasks',
    sql: `SELECT * FROM tasks
           WHERE organization_id = $1 AND project_id = $2 AND deleted_at IS NULL
           ORDER BY created_at ASC, id ASC LIMIT 51`,
    params: (c) => [c.org, c.project],
  },
  {
    name: 'tasks: project list filtered by status',
    source: 'GET /projects/:id/tasks?status=',
    sql: `SELECT * FROM tasks
           WHERE organization_id = $1 AND project_id = $2 AND deleted_at IS NULL AND status = 'in_progress'
           ORDER BY created_at ASC, id ASC LIMIT 51`,
    params: (c) => [c.org, c.project],
  },
  {
    name: 'tasks: subtask counts of a page',
    source: 'GET /projects/:id/tasks, GET /tasks/:id',
    sql: `SELECT count(*), parent_id, status FROM tasks
           WHERE organization_id = $1 AND parent_id = ANY($2::uuid[]) AND deleted_at IS NULL
           GROUP BY parent_id, status`,
    params: (c) => [c.org, c.pageTasks],
  },
  {
    name: 'tasks: assignees of a page (Prisma relation load)',
    source: 'GET /projects/:id/tasks',
    sql: `SELECT * FROM task_assignees
           WHERE organization_id = ANY($1::uuid[]) AND project_id = ANY($2::uuid[]) AND task_id = ANY($3::uuid[])`,
    params: (c) => [c.pageTasks.map(() => c.org), c.pageTasks.map(() => c.project), c.pageTasks],
  },
  {
    name: 'tasks: my open tasks across projects',
    source: 'GET /me/tasks',
    sql: `SELECT t.* FROM tasks t
           WHERE t.organization_id = $1 AND t.deleted_at IS NULL
             AND t.status NOT IN ('completed', 'cancelled')
             AND EXISTS (SELECT 1 FROM task_assignees a
                          WHERE a.organization_id = t.organization_id AND a.task_id = t.id AND a.membership_id = $2)
           ORDER BY t.due_date ASC NULLS LAST, t.created_at ASC, t.id ASC LIMIT 601`,
    params: (c) => [c.org, c.membership],
  },
  {
    name: 'tasks: org-wide overdue (dashboard)',
    source: 'GET /dashboards/executive',
    sql: `SELECT count(*) FROM tasks
           WHERE organization_id = $1 AND deleted_at IS NULL AND due_date < CURRENT_DATE
             AND status NOT IN ('completed', 'cancelled')`,
    params: (c) => [c.org],
  },
  {
    name: 'activity: project feed',
    source: 'GET /projects/:id/activity',
    sql: `SELECT * FROM audit_logs
           WHERE organization_id = $1 AND outcome = 'success'
             AND ((resource_type = 'project' AND resource_id = $2) OR summary #> '{projectId}' = to_jsonb($2::text))
           ORDER BY created_at DESC, id DESC LIMIT 26`,
    params: (c) => [c.org, c.project],
  },
  {
    name: 'audit: org log, newest first',
    source: 'GET /audit-logs',
    sql: `SELECT * FROM audit_logs WHERE organization_id = $1 ORDER BY created_at DESC, id DESC LIMIT 51`,
    params: (c) => [c.org],
  },
  {
    name: 'notifications: my feed',
    source: 'GET /notifications',
    sql: `SELECT * FROM notifications WHERE organization_id = $1 AND recipient_user_id = $2
           ORDER BY created_at DESC, id DESC LIMIT 26`,
    params: (c) => [c.org, c.user],
  },
  {
    name: 'approvals: inbox (pending assignments)',
    source: 'GET /approvals/inbox',
    sql: `SELECT a.* FROM approval_step_approvers a
            JOIN approval_request_steps s ON s.organization_id = a.organization_id AND s.id = a.step_id
            JOIN approval_requests r ON r.organization_id = a.organization_id AND r.id = a.request_id
           WHERE a.organization_id = $1 AND a.status = 'pending' AND a.membership_id = $2
             AND s.status = 'active' AND r.status = 'pending' AND r.submitter_membership_id <> $2
           ORDER BY a.created_at ASC, a.id ASC LIMIT 26`,
    params: (c) => [c.org, c.approver],
  },
  {
    name: 'time: my entries, newest first',
    source: 'GET /time/entries',
    sql: `SELECT * FROM time_entries WHERE organization_id = $1 AND membership_id = $2
           ORDER BY work_date DESC, started_at DESC, id ASC LIMIT 101`,
    params: (c) => [c.org, c.membership],
  },
  {
    name: 'time: running timer',
    source: 'GET /time/current, POST /time/start',
    sql: `SELECT * FROM time_entries WHERE organization_id = $1 AND membership_id = $2 AND status = 'running'`,
    params: (c) => [c.org, c.membership],
  },
  {
    name: 'publishing: job queue, recently updated',
    source: 'GET /publishing/jobs',
    sql: `SELECT * FROM publishing_jobs WHERE organization_id = $1 ORDER BY updated_at DESC, id ASC LIMIT 50`,
    params: (c) => [c.org],
  },
  {
    name: 'publishing: attention list',
    source: 'GET /publishing/jobs?attention=true',
    sql: `SELECT * FROM publishing_jobs WHERE organization_id = $1
             AND status IN ('failed', 'reconciliation_required')
           ORDER BY updated_at DESC, id ASC LIMIT 50`,
    params: (c) => [c.org],
  },
  {
    name: 'automation: workflow run history',
    source: 'GET /automation/workflows/:id/runs',
    sql: `SELECT * FROM workflow_runs WHERE organization_id = $1 AND workflow_id = $2
           ORDER BY created_at DESC, id DESC LIMIT 51`,
    params: (c) => [c.org, c.workflow],
  },
  {
    name: 'projects: org list',
    source: 'GET /projects',
    sql: `SELECT * FROM projects WHERE organization_id = $1 ORDER BY created_at ASC, id ASC LIMIT 26`,
    params: (c) => [c.org],
  },
];

/** Plain-text EXPLAIN of one query as plan_app in the tenant context (read-only, rolled back). */
export async function explainAll(pool, ctx, { analyze = true } = {}) {
  const out = [];
  for (const q of HOT_QUERIES) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query(
        "SELECT set_config('app.org_id', $1, true), set_config('app.user_id', $2, true)",
        [ctx.org, ctx.user],
      );
      const opts = analyze ? 'ANALYZE, BUFFERS' : 'COSTS';
      const { rows } = await client.query(`EXPLAIN (${opts}) ${q.sql}`, q.params(ctx));
      const plan = rows.map((r) => r['QUERY PLAN']).join('\n');
      const ms = Number(plan.match(/Execution Time: ([\d.]+) ms/)?.[1] ?? NaN);
      out.push({ name: q.name, source: q.source, plan, executionMs: ms });
    } catch (err) {
      out.push({ name: q.name, source: q.source, plan: `ERROR: ${err.message}`, executionMs: NaN });
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  }
  return out;
}
