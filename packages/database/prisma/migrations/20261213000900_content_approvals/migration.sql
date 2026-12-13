-- Task 3.3: content approvals (QA -> marketing -> optional brand / client) on the approval engine.
--
-- 1. content_approval_settings: the per-brand override of the approval route (an alternative template, and whether
--    the brand and/or the client must approve, with the explicit approver / recipient lists).
-- 2. plan_ensure_content_approval_templates(org): the default `content-default` template (resource type
--    `content_post`) every organization starts with. Provisioned for existing organizations below, for new ones by
--    a trigger on organizations, and on demand (the function is idempotent and checks the tenant context).

-- ---------------------------------------------------------------------------
-- 1. Per-brand approval settings
-- ---------------------------------------------------------------------------
CREATE TABLE "content_approval_settings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    -- null: the organization default (`content-default`); otherwise the key of an active `content_post` template
    "template_key" TEXT,
    "brand_approval_required" BOOLEAN NOT NULL DEFAULT false,
    "brand_approver_membership_ids" UUID[] NOT NULL DEFAULT '{}',
    "client_approval_required" BOOLEAN NOT NULL DEFAULT false,
    -- opaque recipient references handed to the client approver resolver (task 3.11 resolves them to memberships)
    "client_recipient_ids" UUID[] NOT NULL DEFAULT '{}',
    "updated_by_membership_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "content_approval_settings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "content_approval_settings_organization_id_id_key" ON "content_approval_settings"("organization_id", "id");
CREATE UNIQUE INDEX "content_approval_settings_organization_id_brand_id_key" ON "content_approval_settings"("organization_id", "brand_id");

ALTER TABLE "content_approval_settings" ADD CONSTRAINT "content_approval_settings_brand_fkey" FOREIGN KEY ("organization_id", "brand_id") REFERENCES "brands"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_approval_settings" ADD CONSTRAINT "content_approval_settings_updated_by_fkey" FOREIGN KEY ("organization_id", "updated_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_approval_settings"
  ADD CONSTRAINT "content_approval_settings_key_shape" CHECK ("template_key" IS NULL OR "template_key" ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  ADD CONSTRAINT "content_approval_settings_brand_list" CHECK (NOT "brand_approval_required" OR cardinality("brand_approver_membership_ids") > 0),
  ADD CONSTRAINT "content_approval_settings_client_list" CHECK (NOT "client_approval_required" OR cardinality("client_recipient_ids") > 0),
  ADD CONSTRAINT "content_approval_settings_list_sizes" CHECK (cardinality("brand_approver_membership_ids") <= 20 AND cardinality("client_recipient_ids") <= 50);

CREATE TRIGGER "content_approval_settings_bump_version" BEFORE UPDATE ON "content_approval_settings" FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();

ALTER TABLE "content_approval_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "content_approval_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "content_approval_settings"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

REVOKE ALL ON "content_approval_settings" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE ON "content_approval_settings" TO plan_app;

-- ---------------------------------------------------------------------------
-- 1b. The media files each content request froze
-- ---------------------------------------------------------------------------
-- One row per file of the frozen version, written when the version is frozen. It lets a file read check "is this
-- exact file part of a request I am (or was) asked to review" with one indexed lookup, instead of scanning request
-- data, and ties the grant to the frozen asset version rather than to the whole asset.
CREATE TABLE "content_approval_files" (
    "organization_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "asset_version_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "content_approval_files_pkey" PRIMARY KEY ("request_id", "file_id")
);

CREATE INDEX "content_approval_files_file_idx" ON "content_approval_files"("organization_id", "file_id");

ALTER TABLE "content_approval_files" ADD CONSTRAINT "content_approval_files_request_fkey" FOREIGN KEY ("organization_id", "request_id") REFERENCES "approval_requests"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_approval_files" ADD CONSTRAINT "content_approval_files_version_fkey" FOREIGN KEY ("organization_id", "asset_version_id") REFERENCES "media_asset_versions"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "content_approval_files" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "content_approval_files" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "content_approval_files"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

REVOKE ALL ON "content_approval_files" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT ON "content_approval_files" TO plan_app;

-- ---------------------------------------------------------------------------
-- 2. The default content approval template
-- ---------------------------------------------------------------------------
-- Steps: QA review (team leads) -> marketing approval (marketing managers) -> brand approval and client approval,
-- each required only when the brand asks for it. The brand and client approvers are lists the content module
-- writes into the request data (`request_list`); the author of the content is excluded through
-- `excludedApproverIds`. The exception owner is the organization owner.
CREATE FUNCTION "plan_ensure_content_approval_templates"(p_org uuid)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_ctx text := current_setting('app.org_id', true);
  v_template uuid;
  v_definition jsonb := $d$
  {
    "exceptionOwner": { "type": "role", "roleKey": "owner" },
    "separationOfDuties": true,
    "steps": [
      { "key": "qa", "name": "QA review", "rule": { "mode": "any" },
        "approvers": [ { "type": "role", "roleKey": "team_lead" } ] },
      { "key": "marketing", "name": "Marketing approval", "rule": { "mode": "any" },
        "approvers": [ { "type": "role", "roleKey": "marketing_manager" } ] },
      { "key": "brand", "name": "Brand approval", "rule": { "mode": "any" },
        "condition": { "field": "brandApprovalRequired", "op": "eq", "value": true },
        "approvers": [ { "type": "request_list", "field": "brandApproverIds" } ] },
      { "key": "client", "name": "Client approval", "rule": { "mode": "any" },
        "condition": { "field": "clientApprovalRequired", "op": "eq", "value": true },
        "approvers": [ { "type": "request_list", "field": "clientApproverIds" } ] }
    ]
  }
  $d$::jsonb;
BEGIN
  IF p_org IS NULL THEN
    RAISE EXCEPTION 'organization is required' USING ERRCODE = '22023';
  END IF;
  -- callable from the API only for the tenant it is working in (the trigger and the migration set the context)
  IF v_ctx IS DISTINCT FROM p_org::text THEN
    RAISE EXCEPTION 'the organization is not in the current tenant context' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public."approval_templates" ("organization_id", "key", "name", "resource_type", "latest_version")
  VALUES (p_org, 'content-default', 'Content approval', 'content_post', 1)
  ON CONFLICT ("organization_id", "key") DO NOTHING
  RETURNING "id" INTO v_template;
  IF v_template IS NOT NULL THEN
    INSERT INTO public."approval_template_versions" ("organization_id", "template_id", "version", "definition")
    VALUES (p_org, v_template, 1, v_definition);
  END IF;
END
$$;
REVOKE ALL ON FUNCTION "plan_ensure_content_approval_templates"(uuid) FROM PUBLIC, plan_worker;
GRANT EXECUTE ON FUNCTION "plan_ensure_content_approval_templates"(uuid) TO plan_app;

-- New organizations: provision in the same transaction as the insert. The tenant context is set for the call only
-- (restored afterwards), so the function's own check passes for the organization being created.
CREATE FUNCTION "plan_provision_org_content_templates"()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_prev text := current_setting('app.org_id', true);
BEGIN
  PERFORM set_config('app.org_id', NEW."id"::text, true);
  PERFORM public."plan_ensure_content_approval_templates"(NEW."id");
  PERFORM set_config('app.org_id', COALESCE(v_prev, ''), true);
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION "plan_provision_org_content_templates"() FROM PUBLIC, plan_app, plan_worker;
CREATE TRIGGER "organizations_content_templates" AFTER INSERT ON "organizations" FOR EACH ROW EXECUTE FUNCTION "plan_provision_org_content_templates"();

-- Existing organizations (the migration runs as the table owner / superuser, which sees every organization).
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT "id" FROM "organizations" LOOP
    PERFORM set_config('app.org_id', r."id"::text, true);
    PERFORM "plan_ensure_content_approval_templates"(r."id");
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
END
$$;
