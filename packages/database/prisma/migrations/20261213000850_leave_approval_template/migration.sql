-- Leave works out of the box: every organization gets an active `leave_request` approval template
-- (one step, approver = the requester's manager; no manager routes to the organization owners).
-- The function is SECURITY DEFINER because approval_templates is under FORCE ROW LEVEL SECURITY keyed on
-- app.org_id; it pins that setting to the new organization for its own writes and restores the caller's value.
CREATE FUNCTION "plan_provision_leave_template"("p_org" uuid)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_prev text := current_setting('app.org_id', true);
  v_template uuid;
BEGIN
  PERFORM set_config('app.org_id', p_org::text, true);
  IF NOT EXISTS (
    SELECT 1 FROM public."approval_templates" WHERE "organization_id" = p_org AND "key" = 'leave-request'
  ) THEN
    INSERT INTO public."approval_templates" ("organization_id", "key", "name", "resource_type", "latest_version")
    VALUES (p_org, 'leave-request', 'Leave request', 'leave_request', 1)
    RETURNING "id" INTO v_template;
    INSERT INTO public."approval_template_versions" ("organization_id", "template_id", "version", "definition")
    VALUES (p_org, v_template, 1, jsonb_build_object(
      'exceptionOwner', jsonb_build_object('type', 'role', 'roleKey', 'owner'),
      'separationOfDuties', true,
      'steps', jsonb_build_array(jsonb_build_object(
        'key', 'manager',
        'name', 'Manager',
        'rule', jsonb_build_object('mode', 'all'),
        'approvers', jsonb_build_array(jsonb_build_object('type', 'reporting_line', 'level', 1))
      ))
    ));
  END IF;
  PERFORM set_config('app.org_id', COALESCE(v_prev, ''), true);
END
$$;

REVOKE ALL ON FUNCTION "plan_provision_leave_template"(uuid) FROM PUBLIC;

CREATE FUNCTION "plan_organizations_leave_template"()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public."plan_provision_leave_template"(NEW."id");
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION "plan_organizations_leave_template"() FROM PUBLIC;

CREATE TRIGGER "organizations_leave_template"
  AFTER INSERT ON "organizations"
  FOR EACH ROW EXECUTE FUNCTION "plan_organizations_leave_template"();

-- Existing organizations.
SELECT "plan_provision_leave_template"("id") FROM "organizations";
