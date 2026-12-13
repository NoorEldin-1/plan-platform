-- Default approval templates for organizations that existed before migrations 20261213000850 (leave) and
-- 20261213000900 (content). Their backfills were no-ops: migrations run as plan_migrator, which is NOBYPASSRLS, and
-- "organizations" is under FORCE ROW LEVEL SECURITY with policies keyed on app.org_id / app.user_id (neither set
-- during a migration), so `SELECT ... FROM organizations` saw no rows. Idempotent: both provisioning functions skip an
-- organization that already has the template (an archived one included, so a deliberate deactivation stays).

-- 1. Submit-time fallback for leave (content already has one: plan_ensure_content_approval_templates). Callable by the
--    API only for the tenant it is working in.
CREATE OR REPLACE FUNCTION "plan_ensure_leave_template"("p_org" uuid)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_org IS NULL THEN
    RAISE EXCEPTION 'organization is required' USING ERRCODE = '22023';
  END IF;
  IF current_setting('app.org_id', true) IS DISTINCT FROM p_org::text THEN
    RAISE EXCEPTION 'the organization is not in the current tenant context' USING ERRCODE = '42501';
  END IF;
  PERFORM public."plan_provision_leave_template"(p_org);
END
$$;

REVOKE ALL ON FUNCTION "plan_ensure_leave_template"(uuid) FROM PUBLIC, plan_worker;
GRANT EXECUTE ON FUNCTION "plan_ensure_leave_template"(uuid) TO plan_app;

-- 2. The backfill. The table owner (plan_migrator) is exempt from RLS only while FORCE is off; this DO block is one
--    statement, so FORCE is off only inside it and no other session ever sees it off.
DO $$
DECLARE
  r record;
BEGIN
  ALTER TABLE "organizations" NO FORCE ROW LEVEL SECURITY;
  FOR r IN SELECT "id" FROM "organizations" LOOP
    PERFORM set_config('app.org_id', r."id"::text, true);
    PERFORM "plan_provision_leave_template"(r."id");
    PERFORM "plan_ensure_content_approval_templates"(r."id");
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  ALTER TABLE "organizations" FORCE ROW LEVEL SECURITY;
END
$$;
