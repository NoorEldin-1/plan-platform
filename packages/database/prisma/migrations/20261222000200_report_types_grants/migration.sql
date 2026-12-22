-- What the overdue tasks, team performance and risk reports read when the worker exports or schedules them.
-- Column-level and SELECT only, like the grants of the report migration.
GRANT SELECT ("code", "title") ON "tasks" TO plan_worker;
GRANT SELECT ("organization_id", "project_id", "number", "title", "probability", "impact", "score", "status",
              "response", "due_date", "owner_membership_id") ON "risks" TO plan_worker;
GRANT SELECT ("id", "display_name") ON "users" TO plan_worker;
