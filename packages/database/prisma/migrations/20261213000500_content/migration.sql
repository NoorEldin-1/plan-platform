-- Task 3.2: content studio. Ideas, posts (lifecycle + revision), per-channel variants, pinned media references,
-- immutable frozen content versions, and the media library with versioned assets (files are the files module's).

-- ---------------------------------------------------------------------------
-- 1. Media library
-- ---------------------------------------------------------------------------
CREATE TABLE "media_assets" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_by_membership_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "media_assets_pkey" PRIMARY KEY ("id")
);

-- One row per completed upload of an asset (the file itself is a row of "files", scanned before it is usable).
CREATE TABLE "media_asset_versions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "file_id" UUID NOT NULL,
    "created_by_membership_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "media_asset_versions_pkey" PRIMARY KEY ("id")
);

-- ---------------------------------------------------------------------------
-- 2. Ideas and posts
-- ---------------------------------------------------------------------------
CREATE TABLE "content_ideas" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "campaign_id" UUID,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "owner_membership_id" UUID NOT NULL,
    "target_date" DATE,
    "created_by_membership_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "content_ideas_pkey" PRIMARY KEY ("id")
);

-- "revision" counts the material edits (caption, targets, per-channel copy, media). Schedules (task 3.6) bind to
-- (post, revision); "current_version_id" is the frozen version submitted for review at that revision and
-- "approved_version_id" the one an approval (task 3.3) accepted. A material edit clears both and bumps the revision.
CREATE TABLE "content_posts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "campaign_id" UUID,
    "idea_id" UUID,
    "title" TEXT NOT NULL,
    "brief" TEXT,
    "caption" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "owner_membership_id" UUID NOT NULL,
    "due_at" TIMESTAMPTZ(3),
    "revision" INTEGER NOT NULL DEFAULT 1,
    "current_version_id" UUID,
    "approved_version_id" UUID,
    "created_by_membership_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "content_posts_pkey" PRIMARY KEY ("id")
);

-- One target channel (a connected social account) of a post. A null copy inherits the post caption; media_mode
-- 'inherit' uses the post's common media, 'custom' uses the references that carry this variant's id.
CREATE TABLE "content_variants" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "social_account_id" UUID NOT NULL,
    "copy" TEXT,
    "media_mode" TEXT NOT NULL DEFAULT 'inherit',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "content_variants_pkey" PRIMARY KEY ("id")
);

-- A reference to one exact asset version. variant_id NULL = the post's common media.
CREATE TABLE "content_media_refs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "variant_id" UUID,
    "asset_id" UUID NOT NULL,
    "asset_version_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "content_media_refs_pkey" PRIMARY KEY ("id")
);

-- A frozen submission: the exact copy and media (versions, checksums) shown to reviewers. Immutable.
CREATE TABLE "content_versions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "content_hash" TEXT NOT NULL,
    "frozen_by_membership_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "content_versions_pkey" PRIMARY KEY ("id")
);

-- ---------------------------------------------------------------------------
-- 3. Keys and indexes
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX "media_assets_organization_id_id_key" ON "media_assets"("organization_id", "id");
CREATE INDEX "media_assets_organization_id_brand_id_status_idx" ON "media_assets"("organization_id", "brand_id", "status");
CREATE UNIQUE INDEX "media_asset_versions_organization_id_id_key" ON "media_asset_versions"("organization_id", "id");
CREATE UNIQUE INDEX "media_asset_versions_org_id_asset_key" ON "media_asset_versions"("organization_id", "id", "asset_id");
CREATE UNIQUE INDEX "media_asset_versions_number_key" ON "media_asset_versions"("organization_id", "asset_id", "version_no");
CREATE UNIQUE INDEX "media_asset_versions_file_key" ON "media_asset_versions"("organization_id", "file_id");
CREATE UNIQUE INDEX "content_ideas_organization_id_id_key" ON "content_ideas"("organization_id", "id");
CREATE INDEX "content_ideas_organization_id_brand_id_status_idx" ON "content_ideas"("organization_id", "brand_id", "status");
CREATE UNIQUE INDEX "content_posts_organization_id_id_key" ON "content_posts"("organization_id", "id");
CREATE INDEX "content_posts_organization_id_brand_id_status_idx" ON "content_posts"("organization_id", "brand_id", "status");
CREATE INDEX "content_posts_organization_id_campaign_id_idx" ON "content_posts"("organization_id", "campaign_id");
CREATE UNIQUE INDEX "content_variants_organization_id_id_key" ON "content_variants"("organization_id", "id");
CREATE UNIQUE INDEX "content_variants_post_account_key" ON "content_variants"("organization_id", "post_id", "social_account_id");
CREATE INDEX "content_variants_organization_id_social_account_id_idx" ON "content_variants"("organization_id", "social_account_id");
CREATE UNIQUE INDEX "content_media_refs_organization_id_id_key" ON "content_media_refs"("organization_id", "id");
CREATE UNIQUE INDEX "content_media_refs_scope_asset_key" ON "content_media_refs"("organization_id", "post_id", (coalesce("variant_id", '00000000-0000-0000-0000-000000000000'::uuid)), "asset_id");
CREATE INDEX "content_media_refs_organization_id_asset_id_idx" ON "content_media_refs"("organization_id", "asset_id");
CREATE UNIQUE INDEX "content_versions_organization_id_id_key" ON "content_versions"("organization_id", "id");
CREATE UNIQUE INDEX "content_versions_organization_id_post_id_version_no_key" ON "content_versions"("organization_id", "post_id", "version_no");

-- ---------------------------------------------------------------------------
-- 4. Foreign keys (composite, organization-aware)
-- ---------------------------------------------------------------------------
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_brand_fkey" FOREIGN KEY ("organization_id", "brand_id") REFERENCES "brands"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_created_by_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "media_asset_versions" ADD CONSTRAINT "media_asset_versions_asset_fkey" FOREIGN KEY ("organization_id", "asset_id") REFERENCES "media_assets"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "media_asset_versions" ADD CONSTRAINT "media_asset_versions_file_fkey" FOREIGN KEY ("organization_id", "file_id") REFERENCES "files"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "media_asset_versions" ADD CONSTRAINT "media_asset_versions_created_by_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_ideas" ADD CONSTRAINT "content_ideas_brand_fkey" FOREIGN KEY ("organization_id", "brand_id") REFERENCES "brands"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_ideas" ADD CONSTRAINT "content_ideas_campaign_fkey" FOREIGN KEY ("organization_id", "campaign_id") REFERENCES "campaigns"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_ideas" ADD CONSTRAINT "content_ideas_owner_fkey" FOREIGN KEY ("organization_id", "owner_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_ideas" ADD CONSTRAINT "content_ideas_created_by_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_posts" ADD CONSTRAINT "content_posts_brand_fkey" FOREIGN KEY ("organization_id", "brand_id") REFERENCES "brands"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_posts" ADD CONSTRAINT "content_posts_campaign_fkey" FOREIGN KEY ("organization_id", "campaign_id") REFERENCES "campaigns"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_posts" ADD CONSTRAINT "content_posts_idea_fkey" FOREIGN KEY ("organization_id", "idea_id") REFERENCES "content_ideas"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_posts" ADD CONSTRAINT "content_posts_owner_fkey" FOREIGN KEY ("organization_id", "owner_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_posts" ADD CONSTRAINT "content_posts_created_by_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_variants" ADD CONSTRAINT "content_variants_post_fkey" FOREIGN KEY ("organization_id", "post_id") REFERENCES "content_posts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_variants" ADD CONSTRAINT "content_variants_account_fkey" FOREIGN KEY ("organization_id", "social_account_id") REFERENCES "social_accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_media_refs" ADD CONSTRAINT "content_media_refs_post_fkey" FOREIGN KEY ("organization_id", "post_id") REFERENCES "content_posts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_media_refs" ADD CONSTRAINT "content_media_refs_variant_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "content_variants"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_media_refs" ADD CONSTRAINT "content_media_refs_asset_version_fkey" FOREIGN KEY ("organization_id", "asset_version_id", "asset_id") REFERENCES "media_asset_versions"("organization_id", "id", "asset_id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_versions" ADD CONSTRAINT "content_versions_post_fkey" FOREIGN KEY ("organization_id", "post_id") REFERENCES "content_posts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_versions" ADD CONSTRAINT "content_versions_frozen_by_fkey" FOREIGN KEY ("organization_id", "frozen_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_posts" ADD CONSTRAINT "content_posts_current_version_fkey" FOREIGN KEY ("organization_id", "current_version_id") REFERENCES "content_versions"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "content_posts" ADD CONSTRAINT "content_posts_approved_version_fkey" FOREIGN KEY ("organization_id", "approved_version_id") REFERENCES "content_versions"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ---------------------------------------------------------------------------
-- 5. Checks
-- ---------------------------------------------------------------------------
ALTER TABLE "media_assets"
  ADD CONSTRAINT "media_assets_name_shape" CHECK (length(btrim("name")) > 0 AND length("name") <= 200),
  ADD CONSTRAINT "media_assets_kind" CHECK ("kind" IN ('image', 'video', 'document')),
  ADD CONSTRAINT "media_assets_status" CHECK ("status" IN ('active', 'archived'));
ALTER TABLE "media_asset_versions"
  ADD CONSTRAINT "media_asset_versions_number_positive" CHECK ("version_no" >= 1);
ALTER TABLE "content_ideas"
  ADD CONSTRAINT "content_ideas_title_shape" CHECK (length(btrim("title")) > 0 AND length("title") <= 200),
  ADD CONSTRAINT "content_ideas_description_len" CHECK ("description" IS NULL OR length("description") <= 4000),
  ADD CONSTRAINT "content_ideas_status" CHECK ("status" IN ('open', 'converted', 'discarded'));
ALTER TABLE "content_posts"
  ADD CONSTRAINT "content_posts_title_shape" CHECK (length(btrim("title")) > 0 AND length("title") <= 200),
  ADD CONSTRAINT "content_posts_brief_len" CHECK ("brief" IS NULL OR length("brief") <= 8000),
  ADD CONSTRAINT "content_posts_caption_len" CHECK (length("caption") <= 10000),
  ADD CONSTRAINT "content_posts_status" CHECK ("status" IN ('draft', 'in_production', 'in_review', 'changes_requested', 'approved', 'scheduled', 'publishing', 'published', 'failed', 'cancelled')),
  ADD CONSTRAINT "content_posts_revision_positive" CHECK ("revision" >= 1),
  -- an approved version is always the frozen one of the current revision
  ADD CONSTRAINT "content_posts_approved_is_current" CHECK ("approved_version_id" IS NULL OR "approved_version_id" = "current_version_id"),
  -- a post that went past review has an approved version; before review it has none
  ADD CONSTRAINT "content_posts_approved_when_ready" CHECK (
    ("status" IN ('approved', 'scheduled', 'publishing', 'published') AND "approved_version_id" IS NOT NULL)
    OR "status" NOT IN ('approved', 'scheduled', 'publishing', 'published')
  ),
  ADD CONSTRAINT "content_posts_frozen_when_reviewed" CHECK ("status" <> 'in_review' OR "current_version_id" IS NOT NULL);
ALTER TABLE "content_variants"
  ADD CONSTRAINT "content_variants_copy_len" CHECK ("copy" IS NULL OR length("copy") <= 10000),
  ADD CONSTRAINT "content_variants_media_mode" CHECK ("media_mode" IN ('inherit', 'custom'));
ALTER TABLE "content_media_refs"
  ADD CONSTRAINT "content_media_refs_position" CHECK ("position" >= 0 AND "position" < 20);
ALTER TABLE "content_versions"
  ADD CONSTRAINT "content_versions_number_positive" CHECK ("version_no" >= 1 AND "revision" >= 1),
  ADD CONSTRAINT "content_versions_hash_shape" CHECK ("content_hash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "content_versions_snapshot_object" CHECK (jsonb_typeof("snapshot") = 'object');

-- ---------------------------------------------------------------------------
-- 6. Triggers
-- ---------------------------------------------------------------------------
CREATE TRIGGER "media_assets_bump_version" BEFORE UPDATE ON "media_assets" FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();
CREATE TRIGGER "content_ideas_bump_version" BEFORE UPDATE ON "content_ideas" FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();
CREATE TRIGGER "content_posts_bump_version" BEFORE UPDATE ON "content_posts" FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();

-- Frozen versions and asset versions never change and are never deleted (the grants already withhold UPDATE/DELETE).
CREATE FUNCTION "plan_content_immutable"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME USING ERRCODE = '23514';
END
$$;
CREATE TRIGGER "content_versions_immutable" BEFORE UPDATE OR DELETE ON "content_versions" FOR EACH ROW EXECUTE FUNCTION "plan_content_immutable"();
CREATE TRIGGER "media_asset_versions_immutable" BEFORE UPDATE OR DELETE ON "media_asset_versions" FOR EACH ROW EXECUTE FUNCTION "plan_content_immutable"();

-- A published post keeps its original version and provider reference: its identity and content are final.
CREATE FUNCTION "plan_content_post_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD."status" IN ('published', 'cancelled') AND (
       NEW."status" IS DISTINCT FROM OLD."status"
    OR NEW."caption" IS DISTINCT FROM OLD."caption"
    OR NEW."revision" IS DISTINCT FROM OLD."revision"
    OR NEW."current_version_id" IS DISTINCT FROM OLD."current_version_id"
    OR NEW."approved_version_id" IS DISTINCT FROM OLD."approved_version_id"
    OR NEW."brand_id" IS DISTINCT FROM OLD."brand_id") THEN
    RAISE EXCEPTION 'a % post cannot change', OLD."status" USING ERRCODE = '23514';
  END IF;
  -- the publisher worker may only make the moves of the publishing pipeline (mirrors the application state machine)
  IF current_user = 'plan_worker' AND NEW."status" IS DISTINCT FROM OLD."status" AND NOT (
       (OLD."status" = 'approved'   AND NEW."status" = 'scheduled')
    OR (OLD."status" = 'scheduled'  AND NEW."status" IN ('approved', 'publishing', 'cancelled'))
    OR (OLD."status" = 'publishing' AND NEW."status" IN ('published', 'failed'))
    OR (OLD."status" = 'failed'     AND NEW."status" = 'scheduled')) THEN
    RAISE EXCEPTION 'the publisher cannot move a post from % to %', OLD."status", NEW."status" USING ERRCODE = '23514';
  END IF;
  IF NEW."revision" < OLD."revision" THEN
    RAISE EXCEPTION 'the revision of a post never decreases' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "content_posts_guard" BEFORE UPDATE ON "content_posts" FOR EACH ROW EXECUTE FUNCTION "plan_content_post_guard"();

-- ---------------------------------------------------------------------------
-- 7. Row-level security
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['media_assets', 'media_asset_versions', 'content_ideas', 'content_posts', 'content_variants', 'content_media_refs', 'content_versions']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$
      CREATE POLICY tenant_isolation ON %I
        AS PERMISSIVE FOR ALL
        USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
        WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
    $p$, t);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- 8. Grants: explicit, nothing by default
-- ---------------------------------------------------------------------------
REVOKE ALL ON "media_assets", "media_asset_versions", "content_ideas", "content_posts", "content_variants", "content_media_refs", "content_versions" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE ON "media_assets", "content_ideas", "content_posts" TO plan_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "content_variants" TO plan_app;
GRANT SELECT, INSERT, DELETE ON "content_media_refs" TO plan_app;
GRANT SELECT, INSERT ON "media_asset_versions", "content_versions" TO plan_app;

-- The trigger functions are callable by nobody directly.
REVOKE ALL ON FUNCTION "plan_content_immutable"(), "plan_content_post_guard"() FROM PUBLIC, plan_app, plan_worker;

-- The publisher (task 3.6, plan_worker) reads what it publishes and moves the post status; it can change nothing else
-- of a post (column-level UPDATE; updated_at because the ORM stamps it). Everything it reads is already frozen in content_versions.snapshot.
GRANT SELECT ON "content_posts", "content_versions", "content_variants", "content_media_refs", "media_assets", "media_asset_versions" TO plan_worker;
GRANT UPDATE ("status", "updated_at") ON "content_posts" TO plan_worker;

-- The worker has no membership and no direct access to audit_logs / outbox_events. This one function performs a
-- publisher status move itself: it locks the post, derives the from-status and revision from the row, checks the
-- move against the publisher's allowed set, the caller's tenant context and (optionally) the revision the job was
-- scheduled for, then updates the status and writes the audit row (actor NULL = system) and the event. It cannot
-- record a transition that did not happen.
CREATE FUNCTION "plan_content_system_transition"(p_org uuid, p_post uuid, p_to text, p_expected_revision integer, p_correlation text)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_ctx uuid := NULLIF(current_setting('app.org_id', true), '')::uuid;
  v_from text;
  v_rev integer;
  v_brand uuid;
BEGIN
  IF p_org IS NULL OR p_post IS NULL OR p_to IS NULL THEN
    RAISE EXCEPTION 'organization, post and target status are required' USING ERRCODE = '22023';
  END IF;
  IF v_ctx IS DISTINCT FROM p_org THEN
    RAISE EXCEPTION 'the post is not in the current tenant context' USING ERRCODE = '42501';
  END IF;
  SELECT "status", "revision", "brand_id" INTO v_from, v_rev, v_brand
    FROM public."content_posts" WHERE "organization_id" = p_org AND "id" = p_post FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'post not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_expected_revision IS NOT NULL AND p_expected_revision <> v_rev THEN
    RAISE EXCEPTION 'the post changed since this job was created' USING ERRCODE = '40001';
  END IF;
  IF NOT (
       (v_from = 'approved'   AND p_to = 'scheduled')
    OR (v_from = 'scheduled'  AND p_to IN ('approved', 'publishing', 'cancelled'))
    OR (v_from = 'publishing' AND p_to IN ('published', 'failed'))
    OR (v_from = 'failed'     AND p_to = 'scheduled')) THEN
    RAISE EXCEPTION 'the publisher cannot move a post from % to %', v_from, p_to USING ERRCODE = '23514';
  END IF;
  UPDATE public."content_posts" SET "status" = p_to WHERE "organization_id" = p_org AND "id" = p_post;
  INSERT INTO public."audit_logs" ("organization_id", "actor_user_id", "operation", "resource_type", "resource_id", "summary", "outcome", "correlation_id")
  VALUES (p_org, NULL, 'content.post.status', 'content_post', p_post,
          jsonb_build_object('from', v_from, 'to', p_to, 'revision', v_rev, 'actor', 'system'), 'success', p_correlation);
  INSERT INTO public."outbox_events" ("organization_id", "event_type", "resource_id", "payload", "correlation_id")
  VALUES (p_org, 'content.post.status_changed', p_post,
          jsonb_build_object('postId', p_post, 'brandId', v_brand, 'revision', v_rev, 'from', v_from, 'to', p_to, 'versionId', NULL, 'system', true), p_correlation);
END
$$;
REVOKE ALL ON FUNCTION "plan_content_system_transition"(uuid, uuid, text, integer, text) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_content_system_transition"(uuid, uuid, text, integer, text) TO plan_worker;
