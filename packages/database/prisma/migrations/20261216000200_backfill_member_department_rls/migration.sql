-- Re-run of 20261216000100_backfill_member_department. That backfill was a no-op: migrations run as
-- plan_migrator (NOBYPASSRLS) and "memberships" / "membership_role_grants" are under FORCE ROW LEVEL SECURITY
-- with policies keyed on app.org_id, which is not set during a migration, so the UPDATE saw no rows.
-- The table owner is exempt from RLS only while FORCE is off; this DO block is one statement, so FORCE is
-- off only inside it and no other session ever sees it off. Idempotent: only rows with no department change.
DO $$
BEGIN
  ALTER TABLE "memberships" NO FORCE ROW LEVEL SECURITY;
  ALTER TABLE "membership_role_grants" NO FORCE ROW LEVEL SECURITY;
  UPDATE "memberships" m
  SET "department_id" = g.dept, "updated_at" = CURRENT_TIMESTAMP
  FROM (
    SELECT "membership_id", MIN("scope_id"::text)::uuid AS dept
    FROM "membership_role_grants"
    WHERE "scope_type" = 'department' AND "revoked_at" IS NULL AND "scope_id" IS NOT NULL
    GROUP BY "membership_id"
    HAVING COUNT(DISTINCT "scope_id") = 1
  ) g
  WHERE m."id" = g."membership_id" AND m."department_id" IS NULL;
  ALTER TABLE "membership_role_grants" FORCE ROW LEVEL SECURITY;
  ALTER TABLE "memberships" FORCE ROW LEVEL SECURITY;
END
$$;
