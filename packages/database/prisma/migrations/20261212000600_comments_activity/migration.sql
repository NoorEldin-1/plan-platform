-- Task 2.8: comments (polymorphic), their edit history and mentions; activity feed index.
--
-- Isolation: every table carries organization_id with a tenant_isolation RLS policy (FORCE). Foreign keys are
-- org-aware composites. Nothing cascades. A comment always belongs to a project (project_id) so activity and
-- archive rules work per project; the polymorphic target is (resource_type, resource_id), validated by the API
-- (a resource-target registry), not by a foreign key.

CREATE TABLE "comments" (
  "id"                 UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id"    UUID           NOT NULL,
  "project_id"         UUID           NOT NULL,
  "resource_type"      TEXT           NOT NULL,
  "resource_id"        UUID           NOT NULL,
  "parent_id"          UUID,
  "author_user_id"     UUID           NOT NULL,
  -- sanitized Tiptap JSON (the API rebuilds it from an allow-list) and its plain text
  "body"               JSONB          NOT NULL,
  "body_text"          TEXT           NOT NULL,
  "version"            INTEGER        NOT NULL DEFAULT 1,
  "edited_at"          TIMESTAMPTZ(3),
  "deleted_at"         TIMESTAMPTZ(3),
  "deleted_by_user_id" UUID,
  "created_at"         TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "comments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "comments_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "comments_project_fkey" FOREIGN KEY ("organization_id", "project_id")
    REFERENCES "projects" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "comments_parent_fkey" FOREIGN KEY ("organization_id", "parent_id")
    REFERENCES "comments" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "comments_author_fkey" FOREIGN KEY ("organization_id", "author_user_id")
    REFERENCES "memberships" ("organization_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "comments_resource_type_shape" CHECK ("resource_type" ~ '^[a-z][a-z0-9_]{0,39}$'),
  CONSTRAINT "comments_body_shape" CHECK (jsonb_typeof("body") = 'object' AND "body"->>'type' = 'doc'),
  CONSTRAINT "comments_text_len" CHECK (length("body_text") <= 10000),
  CONSTRAINT "comments_version_positive" CHECK ("version" >= 1),
  CONSTRAINT "comments_not_own_parent" CHECK ("parent_id" IS NULL OR "parent_id" <> "id")
);
CREATE INDEX "comments_resource_idx"
  ON "comments" ("organization_id", "resource_type", "resource_id", "created_at" DESC, "id" DESC);
CREATE INDEX "comments_project_idx" ON "comments" ("organization_id", "project_id");

CREATE TABLE "comment_revisions" (
  "id"                UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id"   UUID           NOT NULL,
  "comment_id"        UUID           NOT NULL,
  "revision"          INTEGER        NOT NULL,
  -- the body as it was BEFORE the edit/delete that created this revision
  "body"              JSONB          NOT NULL,
  "edited_by_user_id" UUID           NOT NULL,
  "created_at"        TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "comment_revisions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "comment_revisions_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "comment_revisions_unique" UNIQUE ("organization_id", "comment_id", "revision"),
  CONSTRAINT "comment_revisions_comment_fkey" FOREIGN KEY ("organization_id", "comment_id")
    REFERENCES "comments" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "comment_revisions_editor_fkey" FOREIGN KEY ("organization_id", "edited_by_user_id")
    REFERENCES "memberships" ("organization_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "comment_revisions_revision_positive" CHECK ("revision" >= 1)
);

-- Who has already been NOTIFIED about a comment (an edit notifies only new mentions). Users who could not read
-- the resource are not recorded and get nothing.
CREATE TABLE "comment_mentions" (
  "id"                UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id"   UUID           NOT NULL,
  "comment_id"        UUID           NOT NULL,
  "mentioned_user_id" UUID           NOT NULL,
  "created_at"        TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "comment_mentions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "comment_mentions_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "comment_mentions_unique" UNIQUE ("organization_id", "comment_id", "mentioned_user_id"),
  CONSTRAINT "comment_mentions_comment_fkey" FOREIGN KEY ("organization_id", "comment_id")
    REFERENCES "comments" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "comment_mentions_user_fkey" FOREIGN KEY ("organization_id", "mentioned_user_id")
    REFERENCES "memberships" ("organization_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- Archived project = read-only comments too (same guard as the other project-owned tables).
CREATE TRIGGER "comments_archived_readonly"
  BEFORE INSERT OR UPDATE OR DELETE ON "comments"
  FOR EACH ROW EXECUTE FUNCTION "plan_project_children_writable"();

-- Activity feed: audit rows are tied to a project by summary.projectId (or resource_type = 'project').
CREATE INDEX "audit_logs_project_activity_idx"
  ON "audit_logs" ("organization_id", (("summary" ->> 'projectId')), "created_at" DESC)
  WHERE "summary" ? 'projectId';

-- Row-level security ----------------------------------------------------------------
ALTER TABLE "comments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "comments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "comments" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

ALTER TABLE "comment_revisions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "comment_revisions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "comment_revisions" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

ALTER TABLE "comment_mentions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "comment_mentions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "comment_mentions" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Grants (explicit: no default grants) ------------------------------------------------
REVOKE ALL ON "comments", "comment_revisions", "comment_mentions" FROM PUBLIC;
REVOKE ALL ON "comments", "comment_revisions", "comment_mentions" FROM plan_app;
REVOKE ALL ON "comments", "comment_revisions", "comment_mentions" FROM plan_worker;

-- Comments are never hard-deleted; only the body, version and the edit/delete markers can change.
GRANT SELECT, INSERT ON "comments" TO plan_app;
GRANT UPDATE ("body", "body_text", "version", "edited_at", "deleted_at", "deleted_by_user_id")
  ON "comments" TO plan_app;
-- History and mention records are append-only.
GRANT SELECT, INSERT ON "comment_revisions" TO plan_app;
GRANT SELECT, INSERT ON "comment_mentions" TO plan_app;
