-- Monthly content plan: planned posts with one row per platform, an idea bank, and staged spreadsheet imports.
CREATE TABLE "content_plan_imports" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "created_by_membership_id" UUID NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'staged',
  "file_name" TEXT NOT NULL,
  "sheet_name" TEXT NOT NULL DEFAULT '',
  "header_signature" TEXT NOT NULL,
  "mapping" JSONB NOT NULL DEFAULT '{}',
  "inserted" INTEGER NOT NULL DEFAULT 0,
  "updated" INTEGER NOT NULL DEFAULT 0,
  "skipped" INTEGER NOT NULL DEFAULT 0,
  "committed_at" TIMESTAMPTZ(3),
  "undone_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "content_plan_imports_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "content_plan_imports_status_known" CHECK ("status" IN ('staged','committed','undone'))
);
CREATE TABLE "content_plan_posts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "project_id" UUID,
  "product" TEXT,
  "planned_date" DATE NOT NULL,
  "planned_time" TEXT,
  "type" TEXT NOT NULL DEFAULT 'image',
  "heading" TEXT NOT NULL DEFAULT '',
  "caption" TEXT NOT NULL DEFAULT '',
  "hashtags" TEXT NOT NULL DEFAULT '',
  "image_brief" TEXT NOT NULL DEFAULT '',
  "design_url" TEXT,
  "status" TEXT NOT NULL DEFAULT 'idea',
  "notes" TEXT NOT NULL DEFAULT '',
  "owner_membership_id" UUID,
  "rating" INTEGER,
  "external_ref" TEXT,
  "external_url" TEXT,
  "import_id" UUID,
  "archived_at" TIMESTAMPTZ(3),
  "created_by_membership_id" UUID NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "content_plan_posts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "content_plan_posts_type_known" CHECK ("type" IN ('image','carousel','reel','story')),
  CONSTRAINT "content_plan_posts_status_known" CHECK ("status" IN ('idea','ready','sent','scheduled','published','failed')),
  CONSTRAINT "content_plan_posts_time" CHECK ("planned_time" IS NULL OR "planned_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  CONSTRAINT "content_plan_posts_rating" CHECK ("rating" IS NULL OR "rating" BETWEEN 1 AND 5),
  CONSTRAINT "content_plan_posts_design_http" CHECK ("design_url" IS NULL OR "design_url" ~* '^https?://')
);
CREATE TABLE "content_plan_channels" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "post_id" UUID NOT NULL,
  "channel" TEXT NOT NULL,
  "caption" TEXT,
  "state" TEXT NOT NULL DEFAULT 'pending',
  "url" TEXT,
  "error" TEXT,
  "published_at" TIMESTAMPTZ(3),
  "views" INTEGER,
  "engagement" INTEGER,
  CONSTRAINT "content_plan_channels_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "content_plan_channels_known" CHECK ("channel" IN ('instagram','facebook','linkedin','x','youtube','tiktok','snapchat','telegram','whatsapp')),
  CONSTRAINT "content_plan_channels_state_known" CHECK ("state" IN ('pending','published','failed')),
  CONSTRAINT "content_plan_channels_http" CHECK ("url" IS NULL OR "url" ~* '^https?://'),
  CONSTRAINT "content_plan_channels_counts" CHECK (COALESCE("views",0) >= 0 AND COALESCE("engagement",0) >= 0)
);
CREATE TABLE "content_plan_ideas" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "project_id" UUID,
  "product" TEXT,
  "title" TEXT NOT NULL,
  "details" TEXT NOT NULL DEFAULT '',
  "channels" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "status" TEXT NOT NULL DEFAULT 'open',
  "post_id" UUID,
  "created_by_membership_id" UUID NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "content_plan_ideas_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "content_plan_ideas_status_known" CHECK ("status" IN ('open','converted','archived'))
);
CREATE TABLE "content_plan_import_rows" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "import_id" UUID NOT NULL,
  "row_no" INTEGER NOT NULL,
  "post_id" UUID,
  "data" JSONB NOT NULL,
  "outcome" TEXT,
  "reason" TEXT,
  "before" JSONB,
  "result_version" INTEGER,
  CONSTRAINT "content_plan_import_rows_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "content_plan_import_rows_outcome_known" CHECK ("outcome" IS NULL OR "outcome" IN ('inserted','updated','skipped'))
);
-- unique keys and indexes
CREATE UNIQUE INDEX "content_plan_imports_organization_id_id_key" ON "content_plan_imports"("organization_id","id");
CREATE INDEX "content_plan_imports_signature_idx" ON "content_plan_imports"("organization_id","created_by_membership_id","header_signature","created_at");
CREATE UNIQUE INDEX "content_plan_posts_organization_id_id_key" ON "content_plan_posts"("organization_id","id");
CREATE INDEX "content_plan_posts_month_idx" ON "content_plan_posts"("organization_id","planned_date","project_id");
CREATE UNIQUE INDEX "content_plan_channels_organization_id_id_key" ON "content_plan_channels"("organization_id","id");
CREATE UNIQUE INDEX "content_plan_channels_post_channel_key" ON "content_plan_channels"("organization_id","post_id","channel");
CREATE UNIQUE INDEX "content_plan_ideas_organization_id_id_key" ON "content_plan_ideas"("organization_id","id");
CREATE INDEX "content_plan_ideas_status_idx" ON "content_plan_ideas"("organization_id","status","created_at");
CREATE UNIQUE INDEX "content_plan_import_rows_organization_id_id_key" ON "content_plan_import_rows"("organization_id","id");
CREATE UNIQUE INDEX "content_plan_import_rows_import_row_key" ON "content_plan_import_rows"("organization_id","import_id","row_no");

ALTER TABLE "content_plan_imports" ADD CONSTRAINT "content_plan_imports_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_plan_posts" ADD CONSTRAINT "content_plan_posts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_plan_channels" ADD CONSTRAINT "content_plan_channels_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_plan_ideas" ADD CONSTRAINT "content_plan_ideas_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_plan_import_rows" ADD CONSTRAINT "content_plan_import_rows_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_plan_imports" ADD CONSTRAINT "content_plan_imports_creator_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_plan_posts" ADD CONSTRAINT "content_plan_posts_project_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_plan_posts" ADD CONSTRAINT "content_plan_posts_owner_fkey" FOREIGN KEY ("organization_id", "owner_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_plan_posts" ADD CONSTRAINT "content_plan_posts_creator_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_plan_posts" ADD CONSTRAINT "content_plan_posts_import_fkey" FOREIGN KEY ("organization_id", "import_id") REFERENCES "content_plan_imports"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_plan_channels" ADD CONSTRAINT "content_plan_channels_post_fkey" FOREIGN KEY ("organization_id", "post_id") REFERENCES "content_plan_posts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_plan_ideas" ADD CONSTRAINT "content_plan_ideas_project_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_plan_ideas" ADD CONSTRAINT "content_plan_ideas_post_fkey" FOREIGN KEY ("organization_id", "post_id") REFERENCES "content_plan_posts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_plan_ideas" ADD CONSTRAINT "content_plan_ideas_creator_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_plan_import_rows" ADD CONSTRAINT "content_plan_import_rows_import_fkey" FOREIGN KEY ("organization_id", "import_id") REFERENCES "content_plan_imports"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "content_plan_imports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "content_plan_imports" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "content_plan_imports" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
REVOKE ALL ON "content_plan_imports" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON "content_plan_imports" TO plan_app;
ALTER TABLE "content_plan_posts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "content_plan_posts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "content_plan_posts" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
REVOKE ALL ON "content_plan_posts" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON "content_plan_posts" TO plan_app;
ALTER TABLE "content_plan_channels" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "content_plan_channels" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "content_plan_channels" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
REVOKE ALL ON "content_plan_channels" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON "content_plan_channels" TO plan_app;
ALTER TABLE "content_plan_ideas" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "content_plan_ideas" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "content_plan_ideas" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
REVOKE ALL ON "content_plan_ideas" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON "content_plan_ideas" TO plan_app;
ALTER TABLE "content_plan_import_rows" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "content_plan_import_rows" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "content_plan_import_rows" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
REVOKE ALL ON "content_plan_import_rows" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON "content_plan_import_rows" TO plan_app;
