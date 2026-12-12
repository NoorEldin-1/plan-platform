-- Task 3.13: goals / OKRs (objectives, key results, check-ins) and the knowledge base (folders, documents, articles with review).
-- Full-text search columns are generated, so they can never drift from the text they index. The text configuration is
-- 'simple' on purpose: it tokenizes English and Arabic alike without a language-specific stemmer.

-- Objectives ---------------------------------------------------------------------------
CREATE TABLE "objectives" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "owner_membership_id" UUID NOT NULL,
    "department_id" UUID,
    "parent_objective_id" UUID,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "closed_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_membership_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "search_vector" tsvector GENERATED ALWAYS AS (
      setweight(to_tsvector('simple'::regconfig, coalesce("title", '')), 'A') ||
      setweight(to_tsvector('simple'::regconfig, coalesce("description", '')), 'B')
    ) STORED,

    CONSTRAINT "objectives_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "objectives_organization_id_id_key" ON "objectives"("organization_id", "id");
CREATE INDEX "objectives_organization_id_department_id_idx" ON "objectives"("organization_id", "department_id");
CREATE INDEX "objectives_organization_id_parent_objective_id_idx" ON "objectives"("organization_id", "parent_objective_id");
CREATE INDEX "objectives_search_idx" ON "objectives" USING GIN ("search_vector");

ALTER TABLE "objectives" ADD CONSTRAINT "objectives_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "objectives" ADD CONSTRAINT "objectives_owner_fkey" FOREIGN KEY ("organization_id", "owner_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "objectives" ADD CONSTRAINT "objectives_creator_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "objectives" ADD CONSTRAINT "objectives_department_fkey" FOREIGN KEY ("organization_id", "department_id") REFERENCES "departments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "objectives" ADD CONSTRAINT "objectives_parent_fkey" FOREIGN KEY ("organization_id", "parent_objective_id") REFERENCES "objectives"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "objectives"
  ADD CONSTRAINT "objectives_title_not_blank" CHECK (length(btrim("title")) > 0 AND length("title") <= 200),
  ADD CONSTRAINT "objectives_description_len" CHECK ("description" IS NULL OR length("description") <= 4000),
  ADD CONSTRAINT "objectives_status_known" CHECK ("status" IN ('draft', 'active', 'closed')),
  ADD CONSTRAINT "objectives_period_order" CHECK ("period_end" >= "period_start"),
  ADD CONSTRAINT "objectives_not_own_parent" CHECK ("parent_objective_id" IS NULL OR "parent_objective_id" <> "id"),
  ADD CONSTRAINT "objectives_version_positive" CHECK ("version" >= 1);

-- Key results --------------------------------------------------------------------------
CREATE TABLE "key_results" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "objective_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "unit" TEXT NOT NULL DEFAULT 'number',
    "start_value" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "target_value" DECIMAL(18,4) NOT NULL,
    "current_value" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "confidence" TEXT NOT NULL DEFAULT 'on_track',
    "owner_membership_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "key_results_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "key_results_organization_id_id_key" ON "key_results"("organization_id", "id");
CREATE INDEX "key_results_organization_id_objective_id_idx" ON "key_results"("organization_id", "objective_id");
ALTER TABLE "key_results" ADD CONSTRAINT "key_results_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "key_results" ADD CONSTRAINT "key_results_objective_fkey" FOREIGN KEY ("organization_id", "objective_id") REFERENCES "objectives"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "key_results" ADD CONSTRAINT "key_results_owner_fkey" FOREIGN KEY ("organization_id", "owner_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "key_results"
  ADD CONSTRAINT "key_results_title_not_blank" CHECK (length(btrim("title")) > 0 AND length("title") <= 200),
  ADD CONSTRAINT "key_results_unit_known" CHECK ("unit" IN ('number', 'percent', 'currency')),
  ADD CONSTRAINT "key_results_confidence_known" CHECK ("confidence" IN ('on_track', 'at_risk', 'off_track')),
  ADD CONSTRAINT "key_results_target_differs" CHECK ("target_value" <> "start_value"),
  ADD CONSTRAINT "key_results_version_positive" CHECK ("version" >= 1);

-- Check-ins (append-only history of a key result's value) -------------------------------
CREATE TABLE "key_result_check_ins" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "key_result_id" UUID NOT NULL,
    "author_membership_id" UUID NOT NULL,
    "value" DECIMAL(18,4) NOT NULL,
    "confidence" TEXT NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "key_result_check_ins_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "key_result_check_ins_organization_id_id_key" ON "key_result_check_ins"("organization_id", "id");
CREATE INDEX "key_result_check_ins_key_result_idx" ON "key_result_check_ins"("organization_id", "key_result_id", "created_at");
ALTER TABLE "key_result_check_ins" ADD CONSTRAINT "key_result_check_ins_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "key_result_check_ins" ADD CONSTRAINT "key_result_check_ins_kr_fkey" FOREIGN KEY ("organization_id", "key_result_id") REFERENCES "key_results"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "key_result_check_ins" ADD CONSTRAINT "key_result_check_ins_author_fkey" FOREIGN KEY ("organization_id", "author_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "key_result_check_ins"
  ADD CONSTRAINT "key_result_check_ins_confidence_known" CHECK ("confidence" IN ('on_track', 'at_risk', 'off_track')),
  ADD CONSTRAINT "key_result_check_ins_note_len" CHECK ("note" IS NULL OR length("note") <= 2000);

-- Knowledge folders --------------------------------------------------------------------
CREATE TABLE "knowledge_folders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "parent_id" UUID,
    "name" TEXT NOT NULL,
    "department_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_membership_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_folders_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "knowledge_folders_organization_id_id_key" ON "knowledge_folders"("organization_id", "id");
CREATE UNIQUE INDEX "knowledge_folders_name_key" ON "knowledge_folders"("organization_id", COALESCE("parent_id", '00000000-0000-0000-0000-000000000000'::uuid), lower("name"));
ALTER TABLE "knowledge_folders" ADD CONSTRAINT "knowledge_folders_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "knowledge_folders" ADD CONSTRAINT "knowledge_folders_parent_fkey" FOREIGN KEY ("organization_id", "parent_id") REFERENCES "knowledge_folders"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "knowledge_folders" ADD CONSTRAINT "knowledge_folders_department_fkey" FOREIGN KEY ("organization_id", "department_id") REFERENCES "departments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "knowledge_folders" ADD CONSTRAINT "knowledge_folders_creator_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "knowledge_folders"
  ADD CONSTRAINT "knowledge_folders_name_not_blank" CHECK (length(btrim("name")) > 0 AND length("name") <= 120),
  ADD CONSTRAINT "knowledge_folders_not_own_parent" CHECK ("parent_id" IS NULL OR "parent_id" <> "id"),
  ADD CONSTRAINT "knowledge_folders_version_positive" CHECK ("version" >= 1);

-- Knowledge documents and articles -----------------------------------------------------
-- A document inherits the department of its folder (denormalized so the search filter is one indexed column).
CREATE TABLE "knowledge_documents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "folder_id" UUID,
    "department_id" UUID,
    "kind" TEXT NOT NULL DEFAULT 'document',
    "title" TEXT NOT NULL,
    "body" JSONB,
    "body_text" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "author_membership_id" UUID NOT NULL,
    "reviewer_membership_id" UUID,
    "review_note" TEXT,
    "submitted_at" TIMESTAMPTZ(3),
    "reviewed_at" TIMESTAMPTZ(3),
    "published_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "search_vector" tsvector GENERATED ALWAYS AS (
      setweight(to_tsvector('simple'::regconfig, coalesce("title", '')), 'A') ||
      setweight(to_tsvector('simple'::regconfig, coalesce("body_text", '')), 'B')
    ) STORED,

    CONSTRAINT "knowledge_documents_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "knowledge_documents_organization_id_id_key" ON "knowledge_documents"("organization_id", "id");
CREATE INDEX "knowledge_documents_folder_idx" ON "knowledge_documents"("organization_id", "folder_id");
CREATE INDEX "knowledge_documents_department_idx" ON "knowledge_documents"("organization_id", "department_id");
CREATE INDEX "knowledge_documents_search_idx" ON "knowledge_documents" USING GIN ("search_vector");
ALTER TABLE "knowledge_documents" ADD CONSTRAINT "knowledge_documents_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "knowledge_documents" ADD CONSTRAINT "knowledge_documents_folder_fkey" FOREIGN KEY ("organization_id", "folder_id") REFERENCES "knowledge_folders"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "knowledge_documents" ADD CONSTRAINT "knowledge_documents_department_fkey" FOREIGN KEY ("organization_id", "department_id") REFERENCES "departments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "knowledge_documents" ADD CONSTRAINT "knowledge_documents_author_fkey" FOREIGN KEY ("organization_id", "author_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "knowledge_documents" ADD CONSTRAINT "knowledge_documents_reviewer_fkey" FOREIGN KEY ("organization_id", "reviewer_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "knowledge_documents"
  ADD CONSTRAINT "knowledge_documents_title_not_blank" CHECK (length(btrim("title")) > 0 AND length("title") <= 200),
  ADD CONSTRAINT "knowledge_documents_kind_known" CHECK ("kind" IN ('document', 'article')),
  ADD CONSTRAINT "knowledge_documents_status_known" CHECK ("status" IN ('draft', 'in_review', 'published', 'archived')),
  ADD CONSTRAINT "knowledge_documents_note_len" CHECK ("review_note" IS NULL OR length("review_note") <= 2000),
  -- Maker-checker: nobody reviews their own article.
  ADD CONSTRAINT "knowledge_documents_reviewer_not_author" CHECK ("reviewer_membership_id" IS NULL OR "reviewer_membership_id" <> "author_membership_id"),
  ADD CONSTRAINT "knowledge_documents_version_positive" CHECK ("version" >= 1);

-- Every UPDATE moves the optimistic-concurrency token (function from the 2.6 migration).
CREATE TRIGGER "objectives_bump_version" BEFORE UPDATE ON "objectives" FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();
CREATE TRIGGER "key_results_bump_version" BEFORE UPDATE ON "key_results" FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();
CREATE TRIGGER "knowledge_folders_bump_version" BEFORE UPDATE ON "knowledge_folders" FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();
CREATE TRIGGER "knowledge_documents_bump_version" BEFORE UPDATE ON "knowledge_documents" FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();

-- RLS + grants -------------------------------------------------------------------------
ALTER TABLE "objectives" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "objectives" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "objectives" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "key_results" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "key_results" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "key_results" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "key_result_check_ins" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "key_result_check_ins" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "key_result_check_ins" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "knowledge_folders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "knowledge_folders" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "knowledge_folders" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "knowledge_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "knowledge_documents" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "knowledge_documents" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

REVOKE ALL ON "objectives", "key_results", "key_result_check_ins", "knowledge_folders", "knowledge_documents" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE ON "objectives" TO plan_app;
GRANT SELECT, INSERT, UPDATE ON "key_results" TO plan_app;
GRANT SELECT, INSERT ON "key_result_check_ins" TO plan_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "knowledge_folders" TO plan_app;
GRANT SELECT, INSERT, UPDATE ON "knowledge_documents" TO plan_app;
