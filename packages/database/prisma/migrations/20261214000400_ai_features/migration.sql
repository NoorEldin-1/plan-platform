-- Task 4.4: AI features. Proposals (the exact action a model suggested, bound by a hash, applied only by a separate
-- human-approved call), the retrieval index (pgvector chunks with visibility keys) and the indexing queue the worker
-- fills from outbox events. The pgvector extension comes from 20261214000200_ai_gateway.

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE "ai_proposals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "capability" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" UUID NOT NULL,
    -- The exact action payload shown to the human; never changed after insert (no UPDATE grant on it).
    "payload" JSONB NOT NULL,
    "payload_hash" TEXT NOT NULL,
    -- Versions of the resources the proposal was built from; re-checked at apply time.
    "resource_versions" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "result" JSONB,
    "usage_id" UUID,
    "correlation_id" TEXT,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMPTZ(3),

    CONSTRAINT "ai_proposals_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "embeddings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_id" UUID NOT NULL,
    "chunk_index" INTEGER NOT NULL,
    -- Visibility keys: narrow the candidate set. The caller's permission on the source is re-checked for every hit.
    "project_id" UUID,
    "department_id" UUID,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "content_hash" TEXT NOT NULL,
    "embedding" vector(768) NOT NULL,
    "model" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "embeddings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ai_index_queue" (
    "organization_id" UUID NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_id" UUID NOT NULL,
    "enqueued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_index_queue_pkey" PRIMARY KEY ("organization_id", "source_type", "source_id")
);

CREATE UNIQUE INDEX "ai_proposals_organization_id_id_key" ON "ai_proposals"("organization_id", "id");
CREATE INDEX "ai_proposals_actor_idx" ON "ai_proposals"("organization_id", "actor_user_id", "created_at" DESC);
CREATE UNIQUE INDEX "embeddings_organization_id_id_key" ON "embeddings"("organization_id", "id");
CREATE UNIQUE INDEX "embeddings_source_chunk_key" ON "embeddings"("organization_id", "source_type", "source_id", "chunk_index");
CREATE INDEX "embeddings_vector_idx" ON "embeddings" USING hnsw ("embedding" vector_cosine_ops);
CREATE INDEX "ai_index_queue_enqueued_idx" ON "ai_index_queue"("organization_id", "enqueued_at");

ALTER TABLE "ai_proposals" ADD CONSTRAINT "ai_proposals_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "ai_proposals" ADD CONSTRAINT "ai_proposals_actor_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "ai_proposals" ADD CONSTRAINT "ai_proposals_usage_fkey" FOREIGN KEY ("organization_id", "usage_id") REFERENCES "ai_usage"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "embeddings" ADD CONSTRAINT "embeddings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "ai_index_queue" ADD CONSTRAINT "ai_index_queue_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "ai_proposals"
  ADD CONSTRAINT "ai_proposals_capability_known" CHECK ("capability" IN ('planning', 'decomposition', 'risks', 'content_draft')),
  ADD CONSTRAINT "ai_proposals_action_known" CHECK ("action" IN ('tasks.create', 'risks.create', 'content.create_draft')),
  ADD CONSTRAINT "ai_proposals_target_known" CHECK ("target_type" IN ('project', 'task', 'brand')),
  ADD CONSTRAINT "ai_proposals_status_known" CHECK ("status" IN ('pending', 'applying', 'applied', 'rejected', 'failed')),
  ADD CONSTRAINT "ai_proposals_hash_shape" CHECK ("payload_hash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "ai_proposals_payload_bounded" CHECK (jsonb_typeof("payload") = 'object' AND pg_column_size("payload") <= 65536),
  ADD CONSTRAINT "ai_proposals_versions_shape" CHECK (jsonb_typeof("resource_versions") = 'array'),
  ADD CONSTRAINT "ai_proposals_decided_shape" CHECK (("status" IN ('pending', 'applying')) = ("decided_at" IS NULL)),
  ADD CONSTRAINT "ai_proposals_expiry_after_create" CHECK ("expires_at" > "created_at");

ALTER TABLE "embeddings"
  ADD CONSTRAINT "embeddings_source_known" CHECK ("source_type" IN ('knowledge_document', 'task', 'project')),
  ADD CONSTRAINT "embeddings_chunk_range" CHECK ("chunk_index" BETWEEN 0 AND 63),
  ADD CONSTRAINT "embeddings_text_bounded" CHECK (length("title") <= 500 AND length("content") BETWEEN 1 AND 4000
    AND length("model") BETWEEN 1 AND 200),
  ADD CONSTRAINT "embeddings_hash_shape" CHECK ("content_hash" ~ '^[0-9a-f]{64}$');

ALTER TABLE "ai_index_queue"
  ADD CONSTRAINT "ai_index_queue_source_known" CHECK ("source_type" IN ('knowledge_document', 'task', 'project'));

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Row level security: tenant-isolated, FORCE so the owner role is bound too.
-- ---------------------------------------------------------------------------------------------------------------
ALTER TABLE "ai_proposals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_proposals" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ai_proposals" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "embeddings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "embeddings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "embeddings" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "ai_index_queue" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_index_queue" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ai_index_queue" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Grants.
--    plan_app: creates proposals and only moves their status (payload, hash and versions are immutable to it);
--              embeds queued sources (reads the queue, replaces a source's chunks, drops the processed queue row).
--    plan_worker: only marks sources as changed (it never reads tasks, projects or documents, nor calls a model).
-- ---------------------------------------------------------------------------------------------------------------
REVOKE ALL ON "ai_proposals", "embeddings", "ai_index_queue" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT ON "ai_proposals" TO plan_app;
GRANT UPDATE ("status", "result", "decided_at") ON "ai_proposals" TO plan_app;
GRANT SELECT, INSERT, DELETE ON "embeddings" TO plan_app;
GRANT SELECT, DELETE ON "ai_index_queue" TO plan_app;

GRANT SELECT, INSERT ON "ai_index_queue" TO plan_worker;
GRANT UPDATE ("enqueued_at") ON "ai_index_queue" TO plan_worker;

-- ---------------------------------------------------------------------------------------------------------------
-- 4. Backfill: queue every existing source of one organization (tasks, projects, knowledge documents). Called by the
--    worker when the `ai` flag is turned on, and once below for organizations that already have it on. SECURITY
--    DEFINER because plan_worker may not read those tables; it only ever writes queue rows of the organization that
--    is the current tenant context, and never reads any text. Idempotent: already queued sources are left alone, and
--    the API skips sources whose chunks are unchanged.
-- ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION "plan_ai_enqueue_sources"("p_org" uuid)
  RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  n integer;
BEGIN
  IF p_org IS NULL THEN
    RAISE EXCEPTION 'organization is required' USING ERRCODE = '22023';
  END IF;
  IF current_setting('app.org_id', true) IS DISTINCT FROM p_org::text THEN
    RAISE EXCEPTION 'the organization is not in the current tenant context' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public."ai_index_queue" ("organization_id", "source_type", "source_id")
  SELECT p_org, s.t, s.id FROM (
    SELECT 'task' AS t, "id" FROM public."tasks" WHERE "organization_id" = p_org AND "deleted_at" IS NULL
    UNION ALL
    SELECT 'project', "id" FROM public."projects" WHERE "organization_id" = p_org
    UNION ALL
    SELECT 'knowledge_document', "id" FROM public."knowledge_documents"
     WHERE "organization_id" = p_org AND "status" <> 'archived'
  ) s
  ON CONFLICT ("organization_id", "source_type", "source_id") DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

REVOKE ALL ON FUNCTION "plan_ai_enqueue_sources"(uuid) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_ai_enqueue_sources"(uuid) TO plan_worker;

-- Once at deploy: organizations where `ai` is on (on by default unless a tenant switched it off). The table owner is
-- exempt from RLS on "organizations" only while FORCE is off; this DO block is one statement.
DO $$
DECLARE
  r record;
BEGIN
  ALTER TABLE "organizations" NO FORCE ROW LEVEL SECURITY;
  FOR r IN SELECT "id" FROM "organizations" LOOP
    PERFORM set_config('app.org_id', r."id"::text, true);
    IF NOT EXISTS (
      SELECT 1 FROM "tenant_feature_flags" WHERE "organization_id" = r."id" AND "key" = 'ai' AND NOT "enabled"
    ) THEN
      PERFORM "plan_ai_enqueue_sources"(r."id");
    END IF;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  ALTER TABLE "organizations" FORCE ROW LEVEL SECURITY;
END
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- 5. Cross-tenant discovery for the API's background indexer: organizations with queued sources (ids only), oldest
--    first. Same device as the other discovery functions: a SELECT-only policy for the owner, open only while the
--    function has raised its transaction-local flag.
-- ---------------------------------------------------------------------------------------------------------------
CREATE POLICY ai_index_queue_scan ON "ai_index_queue"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.ai_index_scan', true) = 'on');

CREATE FUNCTION "plan_ai_index_due"(p_limit integer)
  RETURNS TABLE ("organization_id" uuid)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 500' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.ai_index_scan', 'on', true);
  RETURN QUERY
  SELECT q."organization_id"
    FROM public."ai_index_queue" q
   GROUP BY q."organization_id"
   ORDER BY min(q."enqueued_at"), q."organization_id"
   LIMIT p_limit;
  PERFORM set_config('app.ai_index_scan', 'off', true);
END
$$;
REVOKE ALL ON FUNCTION "plan_ai_index_due"(integer) FROM PUBLIC, plan_worker;
GRANT EXECUTE ON FUNCTION "plan_ai_index_due"(integer) TO plan_app;
