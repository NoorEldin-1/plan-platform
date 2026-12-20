-- Delivery procedure (v1.2): procedure templates and their immutable versions, organization role defaults,
-- per-project roles, stages/gates with criteria and outputs, the tailoring log, template recommendations and the
-- project profile (environments + sealed test-account credentials). Existing projects are untouched (all new
-- project columns are nullable / default empty).

ALTER TABLE "projects"
  ADD COLUMN "procedure_template_version_id" UUID,
  ADD COLUMN "procedure_primary_code" TEXT,
  ADD COLUMN "procedure_hybrid_codes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "tasks"
  ADD COLUMN "stage_code" TEXT,
  ADD COLUMN "build_track" TEXT;
ALTER TABLE "tasks"
  ADD CONSTRAINT "tasks_stage_code_shape" CHECK ("stage_code" IS NULL OR "stage_code" ~ '^[A-Za-z][A-Za-z0-9_]{0,31}$'),
  ADD CONSTRAINT "tasks_build_track_shape" CHECK ("build_track" IS NULL OR "build_track" ~ '^[a-z][a-z0-9_]{0,63}$');
CREATE INDEX "tasks_org_project_stage_idx" ON "tasks"("organization_id", "project_id", "stage_code");

CREATE TABLE "procedure_templates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "built_in" BOOLEAN NOT NULL DEFAULT false,
    "latest_version" INTEGER NOT NULL DEFAULT 1,
    "draft_definition" JSONB,
    "copied_from_template_id" UUID,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "procedure_templates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "procedure_templates_code_shape" CHECK ("code" ~ '^[A-Z][A-Z0-9_]{0,31}$'),
    CONSTRAINT "procedure_templates_version_positive" CHECK ("latest_version" >= 1)
);
CREATE UNIQUE INDEX "procedure_templates_organization_id_id_key" ON "procedure_templates"("organization_id", "id");
CREATE UNIQUE INDEX "procedure_templates_org_code_key" ON "procedure_templates"("organization_id", "code");
ALTER TABLE "procedure_templates" ADD CONSTRAINT "procedure_templates_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "procedure_templates" ADD CONSTRAINT "procedure_templates_copied_from_fkey" FOREIGN KEY ("organization_id", "copied_from_template_id") REFERENCES "procedure_templates"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE "procedure_template_versions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "definition" JSONB NOT NULL,
    "published_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_by_membership_id" UUID,
    CONSTRAINT "procedure_template_versions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "procedure_template_versions_version_positive" CHECK ("version" >= 1)
);
CREATE UNIQUE INDEX "procedure_template_versions_organization_id_id_key" ON "procedure_template_versions"("organization_id", "id");
CREATE UNIQUE INDEX "procedure_template_versions_org_tpl_version_key" ON "procedure_template_versions"("organization_id", "template_id", "version");
ALTER TABLE "procedure_template_versions" ADD CONSTRAINT "procedure_template_versions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "procedure_template_versions" ADD CONSTRAINT "procedure_template_versions_template_fkey" FOREIGN KEY ("organization_id", "template_id") REFERENCES "procedure_templates"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "procedure_template_versions" ADD CONSTRAINT "procedure_template_versions_published_by_membership_id_fkey" FOREIGN KEY ("organization_id", "published_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- A published version never changes (version lock, spec rule 7).
CREATE FUNCTION "plan_procedure_version_immutable"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'a published procedure template version is immutable' USING ERRCODE = '23514';
END
$$;
REVOKE ALL ON FUNCTION "plan_procedure_version_immutable"() FROM PUBLIC;
CREATE TRIGGER "procedure_template_versions_immutable" BEFORE UPDATE OR DELETE ON "procedure_template_versions"
  FOR EACH ROW EXECUTE FUNCTION "plan_procedure_version_immutable"();

ALTER TABLE "projects" ADD CONSTRAINT "projects_procedure_version_fkey" FOREIGN KEY ("organization_id", "procedure_template_version_id") REFERENCES "procedure_template_versions"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE "org_role_defaults" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "role" TEXT NOT NULL,
    "membership_id" UUID,
    "team_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "org_role_defaults_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "org_role_defaults_role_known" CHECK ("role" IN ('project_owner', 'tech_lead', 'qa', 'marketing', 'management')),
    CONSTRAINT "org_role_defaults_one_holder" CHECK (NOT ("membership_id" IS NOT NULL AND "team_id" IS NOT NULL))
);
CREATE UNIQUE INDEX "org_role_defaults_organization_id_id_key" ON "org_role_defaults"("organization_id", "id");
CREATE UNIQUE INDEX "org_role_defaults_org_role_key" ON "org_role_defaults"("organization_id", "role");
ALTER TABLE "org_role_defaults" ADD CONSTRAINT "org_role_defaults_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "org_role_defaults" ADD CONSTRAINT "org_role_defaults_membership_id_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "org_role_defaults" ADD CONSTRAINT "org_role_defaults_team_fkey" FOREIGN KEY ("organization_id", "team_id") REFERENCES "teams"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE "project_roles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "role" TEXT NOT NULL,
    "membership_id" UUID,
    "team_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "project_roles_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "project_roles_role_known" CHECK ("role" IN ('project_owner', 'tech_lead', 'qa', 'marketing', 'management')),
    CONSTRAINT "project_roles_one_holder" CHECK (NOT ("membership_id" IS NOT NULL AND "team_id" IS NOT NULL))
);
CREATE UNIQUE INDEX "project_roles_organization_id_id_key" ON "project_roles"("organization_id", "id");
CREATE UNIQUE INDEX "project_roles_org_project_role_key" ON "project_roles"("organization_id", "project_id", "role");
ALTER TABLE "project_roles" ADD CONSTRAINT "project_roles_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "project_roles" ADD CONSTRAINT "project_roles_project_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "project_roles" ADD CONSTRAINT "project_roles_membership_id_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "project_roles" ADD CONSTRAINT "project_roles_team_fkey" FOREIGN KEY ("organization_id", "team_id") REFERENCES "teams"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE "project_stages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "phase_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "weight" INTEGER NOT NULL DEFAULT 0,
    "owner_role" TEXT NOT NULL,
    "assignee_membership_id" UUID,
    "status" TEXT NOT NULL,
    "approval_mode" TEXT,
    "approval_request_id" UUID,
    "profile_sections" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "started_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "completed_by_membership_id" UUID,
    "merged_into_code" TEXT,
    "reopen_reason" TEXT,
    "rejection_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "project_stages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "project_stages_kind_known" CHECK ("kind" IN ('stage', 'gate')),
    CONSTRAINT "project_stages_owner_role_known" CHECK ("owner_role" IN ('project_owner', 'tech_lead', 'qa', 'marketing', 'management')),
    CONSTRAINT "project_stages_status_known" CHECK (
      ("kind" = 'stage' AND "status" IN ('locked', 'open', 'in_progress', 'awaiting_signoff', 'done', 'merged'))
      OR ("kind" = 'gate' AND "status" IN ('locked', 'pending', 'approved', 'rejected'))),
    CONSTRAINT "project_stages_weight_range" CHECK ("weight" BETWEEN 0 AND 100),
    CONSTRAINT "project_stages_approval_mode_known" CHECK ("approval_mode" IS NULL OR "approval_mode" IN ('any', 'all'))
);
CREATE UNIQUE INDEX "project_stages_organization_id_id_key" ON "project_stages"("organization_id", "id");
CREATE UNIQUE INDEX "project_stages_org_project_code_key" ON "project_stages"("organization_id", "project_id", "code");
CREATE INDEX "project_stages_org_project_position_idx" ON "project_stages"("organization_id", "project_id", "position");
ALTER TABLE "project_stages" ADD CONSTRAINT "project_stages_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "project_stages" ADD CONSTRAINT "project_stages_project_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "project_stages" ADD CONSTRAINT "project_stages_phase_fkey" FOREIGN KEY ("organization_id", "phase_id") REFERENCES "project_phases"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "project_stages" ADD CONSTRAINT "project_stages_assignee_membership_id_fkey" FOREIGN KEY ("organization_id", "assignee_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "project_stages" ADD CONSTRAINT "project_stages_completed_by_membership_id_fkey" FOREIGN KEY ("organization_id", "completed_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "project_stages" ADD CONSTRAINT "project_stages_approval_request_fkey" FOREIGN KEY ("organization_id", "approval_request_id") REFERENCES "approval_requests"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE "stage_criteria" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "stage_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "text_ar" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "checked_at" TIMESTAMPTZ(3),
    "checked_by_membership_id" UUID,
    CONSTRAINT "stage_criteria_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "stage_criteria_organization_id_id_key" ON "stage_criteria"("organization_id", "id");
CREATE UNIQUE INDEX "stage_criteria_org_stage_key_key" ON "stage_criteria"("organization_id", "stage_id", "key");
ALTER TABLE "stage_criteria" ADD CONSTRAINT "stage_criteria_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "stage_criteria" ADD CONSTRAINT "stage_criteria_stage_fkey" FOREIGN KEY ("organization_id", "stage_id") REFERENCES "project_stages"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "stage_criteria" ADD CONSTRAINT "stage_criteria_checked_by_membership_id_fkey" FOREIGN KEY ("organization_id", "checked_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE "stage_outputs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "stage_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "link_kind" TEXT,
    "url" TEXT,
    "knowledge_document_id" UUID,
    "file_id" UUID,
    "linked_at" TIMESTAMPTZ(3),
    "linked_by_membership_id" UUID,
    CONSTRAINT "stage_outputs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "stage_outputs_link_shape" CHECK (
      ("link_kind" IS NULL AND "url" IS NULL AND "knowledge_document_id" IS NULL AND "file_id" IS NULL AND "linked_at" IS NULL)
      OR ("link_kind" = 'url' AND "url" LIKE 'https://%' AND "knowledge_document_id" IS NULL AND "file_id" IS NULL AND "linked_at" IS NOT NULL)
      OR ("link_kind" = 'knowledge' AND "knowledge_document_id" IS NOT NULL AND "url" IS NULL AND "file_id" IS NULL AND "linked_at" IS NOT NULL)
      OR ("link_kind" = 'file' AND "file_id" IS NOT NULL AND "url" IS NULL AND "knowledge_document_id" IS NULL AND "linked_at" IS NOT NULL))
);
CREATE UNIQUE INDEX "stage_outputs_organization_id_id_key" ON "stage_outputs"("organization_id", "id");
CREATE UNIQUE INDEX "stage_outputs_org_stage_key_key" ON "stage_outputs"("organization_id", "stage_id", "key");
ALTER TABLE "stage_outputs" ADD CONSTRAINT "stage_outputs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "stage_outputs" ADD CONSTRAINT "stage_outputs_stage_fkey" FOREIGN KEY ("organization_id", "stage_id") REFERENCES "project_stages"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "stage_outputs" ADD CONSTRAINT "stage_outputs_knowledge_fkey" FOREIGN KEY ("organization_id", "knowledge_document_id") REFERENCES "knowledge_documents"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "stage_outputs" ADD CONSTRAINT "stage_outputs_file_fkey" FOREIGN KEY ("organization_id", "file_id") REFERENCES "files"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "stage_outputs" ADD CONSTRAINT "stage_outputs_linked_by_membership_id_fkey" FOREIGN KEY ("organization_id", "linked_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE "tailoring_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "actor_membership_id" UUID NOT NULL,
    "change_request_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "tailoring_logs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "tailoring_logs_action_known" CHECK ("action" IN ('merge', 'demote_poc', 'add_hybrid_track', 'reweight')),
    CONSTRAINT "tailoring_logs_reason_length" CHECK (length(btrim("reason")) BETWEEN 1 AND 1000)
);
CREATE UNIQUE INDEX "tailoring_logs_organization_id_id_key" ON "tailoring_logs"("organization_id", "id");
CREATE INDEX "tailoring_logs_org_project_created_idx" ON "tailoring_logs"("organization_id", "project_id", "created_at");
ALTER TABLE "tailoring_logs" ADD CONSTRAINT "tailoring_logs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "tailoring_logs" ADD CONSTRAINT "tailoring_logs_project_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "tailoring_logs" ADD CONSTRAINT "tailoring_logs_actor_membership_id_fkey" FOREIGN KEY ("organization_id", "actor_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "tailoring_logs" ADD CONSTRAINT "tailoring_logs_change_request_fkey" FOREIGN KEY ("organization_id", "change_request_id") REFERENCES "change_requests"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE "template_recommendations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID,
    "brief" TEXT NOT NULL,
    "brief_hash" TEXT NOT NULL,
    "signals" JSONB NOT NULL DEFAULT '[]',
    "ranking" JSONB NOT NULL,
    "no_strong_fit" BOOLEAN NOT NULL,
    "source" TEXT NOT NULL,
    "chosen_code" TEXT,
    "chosen_reason" TEXT,
    "actor_membership_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "template_recommendations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "template_recommendations_source_known" CHECK ("source" IN ('ai', 'rules'))
);
CREATE UNIQUE INDEX "template_recommendations_organization_id_id_key" ON "template_recommendations"("organization_id", "id");
ALTER TABLE "template_recommendations" ADD CONSTRAINT "template_recommendations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "template_recommendations" ADD CONSTRAINT "template_recommendations_project_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "template_recommendations" ADD CONSTRAINT "template_recommendations_actor_membership_id_fkey" FOREIGN KEY ("organization_id", "actor_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE "project_environments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "requires_login" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT NOT NULL DEFAULT '',
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "project_environments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "project_environments_kind_known" CHECK ("kind" IN ('staging', 'production', 'demo', 'docs', 'other')),
    CONSTRAINT "project_environments_https" CHECK ("url" LIKE 'https://%')
);
CREATE UNIQUE INDEX "project_environments_organization_id_id_key" ON "project_environments"("organization_id", "id");
CREATE INDEX "project_environments_org_project_position_idx" ON "project_environments"("organization_id", "project_id", "position");
ALTER TABLE "project_environments" ADD CONSTRAINT "project_environments_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "project_environments" ADD CONSTRAINT "project_environments_project_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE "environment_credentials" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "environment_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "username" TEXT NOT NULL DEFAULT '',
    "secret_ciphertext" TEXT NOT NULL,
    "secret_key_version" TEXT NOT NULL,
    "created_by_membership_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "environment_credentials_pkey" PRIMARY KEY ("id"),
    -- sealed blob only (v1.<key>.<iv>.<tag>.<ct>), never plaintext
    CONSTRAINT "environment_credentials_sealed" CHECK ("secret_ciphertext" LIKE 'v1.%')
);
CREATE UNIQUE INDEX "environment_credentials_organization_id_id_key" ON "environment_credentials"("organization_id", "id");
CREATE INDEX "environment_credentials_org_env_idx" ON "environment_credentials"("organization_id", "environment_id");
ALTER TABLE "environment_credentials" ADD CONSTRAINT "environment_credentials_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "environment_credentials" ADD CONSTRAINT "environment_credentials_environment_fkey" FOREIGN KEY ("organization_id", "environment_id") REFERENCES "project_environments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "environment_credentials" ADD CONSTRAINT "environment_credentials_created_by_membership_id_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
