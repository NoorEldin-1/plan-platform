# Executive dashboard (task 2.13)

Endpoints (all `GET`, all need `report.read`; every figure is further narrowed to the projects the caller may read
**and** hold `report.read` on, so a department-scoped grant sees only its department):

- `/api/v1/dashboards/executive?from&to&departmentId&projectId` returns the metrics, project rows and exceptions.
- `/api/v1/dashboards/executive/drilldown/:metric?...&limit` returns the records behind one metric (`active-projects`,
  `at-risk-projects`, `overdue-tasks`, `completed-tasks`, `on-time-milestones`, `pending-approvals`, `budget`).
  `total` always equals the dashboard number for the same filters.

Web: `/executive` and `/executive/:metric` (the employee home stays `/dashboard`, task 2.12).

## Formulas (spec p.10 and p.4)

| Metric | Rule implemented |
|---|---|
| Active projects | Projects in `active` status the caller may see; `atRisk` is the health flag below. |
| Overdue tasks | Open tasks (status not completed/cancelled, not deleted) with a due date before today in the organization time zone. A task due today is not overdue. Tasks without a due date are never overdue. |
| Completed tasks | Distinct tasks with a `completed` event in `task_status_history` inside the period (tenant-local days, `[from 00:00, to+1 00:00)`) that are still completed. Completed twice = once; reopened afterwards = not counted. |
| On-time delivery | milestones achieved in the period; on time when the tenant-local day of `achieved_at` is on or before the milestone due day. Ratio = on time / achieved, 4 decimals half up, `null` when the denominator is zero. `denominator` and `sampleSize` are returned. |
| Pending approvals | Requests in `pending` status; oldest age in whole tenant-local days; escalated = the active step has `escalated_at`; overdue = the active step `due_at` is in the past. |
| Budget variance | `BudgetsService.summaryForProjects`; planned, actual and `variance = planned - actual` as exact decimal strings, totalled per currency (never converted or mixed). |
| Workload | Assigned = sum of `estimate_minutes` of open leaf tasks with an assignee; unestimated tasks counted separately. Available = scheduled working minutes minus holidays and approved leave of the people holding that work, over the report period (capacity module, task 3.10); `null` when nobody holds assigned work, `capacity: unavailable` with no ratio when it is zero. |
| Marketing | `available: false, reason: studio_not_enabled` until the studio ships. |
| Progress | `projectsTaskProgress`: completed leaf tasks / eligible leaf tasks (cancelled and deleted excluded); `null` ratio when the denominator is zero. |
| Health | Active projects only: at risk when an open milestone is overdue, an open blocking risk exists, or the budget reached its alert threshold (`BudgetsService`); reasons are listed. |

## Rulings (the specification is silent)

1. Archived projects are excluded from every figure; draft, on-hold and delivered projects are included in task,
   milestone, budget and approval figures but only `active` ones count as "active" and carry a health value.
2. Milestone baseline: the milestone `due_date` is the baseline (no re-baselining exists yet).
3. Default period: the last 30 days ending today, tenant-local, both inclusive; the maximum is 366 days.
4. Approvals are organization-wide: they need `approval.read` at organization scope (same rule as the approvals list
   with `scope=all`). Without it the metric is `available: false`, its drill-down is 404, and department/project
   filters do not apply to approvals.
5. A `projectId` filter the caller cannot see is 404 (indistinguishable from a missing project).
6. The project table lists at most 100 projects (at risk first); metrics always cover all projects.
7. "Today" for overdue tasks and milestones, and the period days, use the organization time zone; risk overdue uses
   the risks module's own UTC day.
8. Manual project-status override with reason and actor (p.4) is not part of this task; health is computed only.
9. The reference design's "variance = spent - budget x progress" is not used: the spec text (planned, actual and their
   difference in the project currency) is binding; the difference is planned minus actual (positive = remaining).
