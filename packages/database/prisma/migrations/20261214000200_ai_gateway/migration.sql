-- Task 4.3: AI gateway. pgvector extension (embeddings arrive with the AI features), the per-tenant AI policy and the
-- AI usage ledger. Audit rows are ordinary audit_logs rows (operation ai.request / ai.denied), linked from the ledger.

-- ---------------------------------------------------------------------------------------------------------------
-- 1. pgvector. Creating an extension that is not "trusted" needs a superuser, so the role bootstrap (dev init SQL,
--    CI, Testcontainers) creates it before migrations run and this statement is then a no-op. An existing database
--    being upgraded must run `CREATE EXTENSION vector;` as a superuser on the pgvector/pgvector:pg16 image first.
-- ---------------------------------------------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
    BEGIN
      CREATE EXTENSION IF NOT EXISTS vector;
    EXCEPTION WHEN insufficient_privilege OR undefined_file THEN
      RAISE EXCEPTION 'The pgvector extension is missing: use the pgvector/pgvector:pg16 image and run CREATE EXTENSION vector as a superuser before migrating'
        USING ERRCODE = '0A000';
    END;
  END IF;
END
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE "ai_policies" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "allowed_providers" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "allowed_models" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "external_providers_allowed" BOOLEAN NOT NULL DEFAULT false,
    "default_provider" TEXT,
    "default_model" TEXT,
    "monthly_token_budget" BIGINT,
    "monthly_cost_budget_micros" BIGINT,
    "retention_days" INTEGER NOT NULL DEFAULT 30,
    "redact_emails" BOOLEAN NOT NULL DEFAULT true,
    "redact_phones" BOOLEAN NOT NULL DEFAULT true,
    "redact_tokens" BOOLEAN NOT NULL DEFAULT true,
    "custom_redaction_patterns" JSONB NOT NULL DEFAULT '[]',
    "updated_by_user_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_policies_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ai_usage" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "actor_user_id" UUID,
    "purpose" TEXT NOT NULL,
    "permitted_action" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "outcome" TEXT,
    "error_code" TEXT,
    "reserved_tokens" INTEGER NOT NULL,
    "reserved_cost_micros" BIGINT NOT NULL DEFAULT 0,
    "prompt_tokens" INTEGER NOT NULL DEFAULT 0,
    "completion_tokens" INTEGER NOT NULL DEFAULT 0,
    "cost_micros" BIGINT NOT NULL DEFAULT 0,
    "redactions" INTEGER NOT NULL DEFAULT 0,
    -- Redacted text, kept for the tenant's retention period only (NULL afterwards; the metadata stays).
    "prompt" TEXT,
    "output" TEXT,
    "content_purged_at" TIMESTAMPTZ(3),
    "audit_log_id" UUID,
    "correlation_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settled_at" TIMESTAMPTZ(3),

    CONSTRAINT "ai_usage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ai_policies_organization_id_key" ON "ai_policies"("organization_id");
CREATE UNIQUE INDEX "ai_policies_organization_id_id_key" ON "ai_policies"("organization_id", "id");
CREATE UNIQUE INDEX "ai_usage_organization_id_id_key" ON "ai_usage"("organization_id", "id");
-- Budget sums (current month) and the usage list.
CREATE INDEX "ai_usage_org_created_idx" ON "ai_usage"("organization_id", "created_at" DESC);
-- Retention discovery: rows that still hold content.
CREATE INDEX "ai_usage_content_idx" ON "ai_usage"("created_at") WHERE "prompt" IS NOT NULL OR "output" IS NOT NULL;
CREATE INDEX "ai_usage_pending_idx" ON "ai_usage"("created_at") WHERE "status" = 'pending';

ALTER TABLE "ai_policies" ADD CONSTRAINT "ai_policies_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "ai_policies" ADD CONSTRAINT "ai_policies_updated_by_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_actor_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_audit_log_fkey" FOREIGN KEY ("organization_id", "audit_log_id") REFERENCES "audit_logs"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "ai_policies"
  ADD CONSTRAINT "ai_policies_retention_range" CHECK ("retention_days" BETWEEN 0 AND 3650),
  ADD CONSTRAINT "ai_policies_token_budget_nonneg" CHECK ("monthly_token_budget" IS NULL OR "monthly_token_budget" >= 0),
  ADD CONSTRAINT "ai_policies_cost_budget_nonneg" CHECK ("monthly_cost_budget_micros" IS NULL OR "monthly_cost_budget_micros" >= 0),
  ADD CONSTRAINT "ai_policies_lists_bounded" CHECK (cardinality("allowed_providers") <= 20 AND cardinality("allowed_models") <= 50),
  ADD CONSTRAINT "ai_policies_patterns_shape" CHECK (jsonb_typeof("custom_redaction_patterns") = 'array' AND jsonb_array_length("custom_redaction_patterns") <= 20),
  ADD CONSTRAINT "ai_policies_version_positive" CHECK ("version" >= 1);

ALTER TABLE "ai_usage"
  ADD CONSTRAINT "ai_usage_kind_known" CHECK ("kind" IN ('chat', 'embedding')),
  ADD CONSTRAINT "ai_usage_status_known" CHECK ("status" IN ('pending', 'settled')),
  ADD CONSTRAINT "ai_usage_outcome_known" CHECK ("outcome" IS NULL OR "outcome" IN ('success', 'unavailable', 'error', 'abandoned')),
  ADD CONSTRAINT "ai_usage_settled_shape" CHECK (("status" = 'settled') = ("outcome" IS NOT NULL AND "settled_at" IS NOT NULL)),
  ADD CONSTRAINT "ai_usage_counts_nonneg" CHECK ("reserved_tokens" >= 0 AND "reserved_cost_micros" >= 0 AND "prompt_tokens" >= 0
    AND "completion_tokens" >= 0 AND "cost_micros" >= 0 AND "redactions" >= 0),
  -- Content exists only for a successful call and never after the purge.
  ADD CONSTRAINT "ai_usage_content_shape" CHECK ((("prompt" IS NULL AND "output" IS NULL) OR "outcome" = 'success')
    AND ("content_purged_at" IS NULL OR ("prompt" IS NULL AND "output" IS NULL))),
  ADD CONSTRAINT "ai_usage_text_bounded" CHECK (length("purpose") BETWEEN 1 AND 100 AND length("permitted_action") BETWEEN 1 AND 100
    AND length("provider") BETWEEN 1 AND 100 AND length("model") BETWEEN 1 AND 200);

CREATE TRIGGER "ai_policies_bump_version" BEFORE UPDATE ON "ai_policies"
  FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();

-- The ledger is append-only in substance: a pending row is settled once; afterwards only its content may be purged.
CREATE FUNCTION "plan_ai_usage_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF (NEW."id", NEW."organization_id", NEW."actor_user_id", NEW."purpose", NEW."permitted_action", NEW."kind",
      NEW."provider", NEW."model", NEW."reserved_tokens", NEW."reserved_cost_micros", NEW."correlation_id", NEW."created_at")
     IS DISTINCT FROM
     (OLD."id", OLD."organization_id", OLD."actor_user_id", OLD."purpose", OLD."permitted_action", OLD."kind",
      OLD."provider", OLD."model", OLD."reserved_tokens", OLD."reserved_cost_micros", OLD."correlation_id", OLD."created_at") THEN
    RAISE EXCEPTION 'ai_usage identity columns are immutable' USING ERRCODE = '42501';
  END IF;
  IF OLD."status" = 'settled' THEN
    IF NEW."status" IS DISTINCT FROM OLD."status" OR NEW."outcome" IS DISTINCT FROM OLD."outcome"
       OR NEW."error_code" IS DISTINCT FROM OLD."error_code" OR NEW."prompt_tokens" <> OLD."prompt_tokens"
       OR NEW."completion_tokens" <> OLD."completion_tokens" OR NEW."cost_micros" <> OLD."cost_micros"
       OR NEW."redactions" <> OLD."redactions" OR NEW."audit_log_id" IS DISTINCT FROM OLD."audit_log_id"
       OR NEW."settled_at" IS DISTINCT FROM OLD."settled_at"
       OR (NEW."prompt" IS NOT NULL AND NEW."prompt" IS DISTINCT FROM OLD."prompt")
       OR (NEW."output" IS NOT NULL AND NEW."output" IS DISTINCT FROM OLD."output") THEN
      RAISE EXCEPTION 'a settled ai_usage row can only have its content purged' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION "plan_ai_usage_guard"() FROM PUBLIC, plan_app, plan_worker;
CREATE TRIGGER "ai_usage_guard" BEFORE UPDATE ON "ai_usage"
  FOR EACH ROW EXECUTE FUNCTION "plan_ai_usage_guard"();

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Row level security: tenant-isolated, FORCE so the owner role is bound too.
-- ---------------------------------------------------------------------------------------------------------------
ALTER TABLE "ai_policies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_policies" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ai_policies" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "ai_usage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_usage" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ai_usage" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- ---------------------------------------------------------------------------------------------------------------
-- 4. Grants. plan_app: manages the policy, reserves and settles usage. plan_worker: reads policies, purges expired
--    content and closes reservations abandoned by a crashed process. Nobody deletes ledger rows.
-- ---------------------------------------------------------------------------------------------------------------
REVOKE ALL ON "ai_policies", "ai_usage" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE ON "ai_policies" TO plan_app;
GRANT SELECT, INSERT ON "ai_usage" TO plan_app;
GRANT UPDATE ("status", "outcome", "error_code", "prompt_tokens", "completion_tokens", "cost_micros", "redactions",
              "prompt", "output", "audit_log_id", "settled_at") ON "ai_usage" TO plan_app;

GRANT SELECT ON "ai_policies" TO plan_worker;
GRANT SELECT ("id", "organization_id", "status", "outcome", "created_at", "content_purged_at") ON "ai_usage" TO plan_worker;
GRANT UPDATE ("prompt", "output", "content_purged_at", "status", "outcome", "error_code", "settled_at") ON "ai_usage" TO plan_worker;

-- ---------------------------------------------------------------------------------------------------------------
-- 5. Retention discovery (cross-tenant, ids only). Same device as plan_report_schedules_due: SELECT-only policies for
--    the table owner, open only while the function has raised its transaction-local flag. The worker then purges
--    inside each tenant's own transaction under RLS.
-- ---------------------------------------------------------------------------------------------------------------
CREATE POLICY ai_retention_scan ON "ai_usage"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.ai_retention', true) = 'on');
CREATE POLICY ai_retention_scan ON "ai_policies"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.ai_retention', true) = 'on');

-- Organizations with content older than their retention (default 30 days), or with reservations pending longer than
-- p_pending_seconds (abandoned by a crashed process).
CREATE FUNCTION "plan_ai_retention_due"(p_now timestamptz, p_pending_seconds integer, p_limit integer)
  RETURNS TABLE ("organization_id" uuid)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_now IS NULL THEN
    RAISE EXCEPTION 'p_now is required' USING ERRCODE = '22023';
  END IF;
  IF p_pending_seconds IS NULL OR p_pending_seconds < 60 OR p_pending_seconds > 86400 THEN
    RAISE EXCEPTION 'p_pending_seconds must be between 60 and 86400' USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 500' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.ai_retention', 'on', true);
  RETURN QUERY
  SELECT DISTINCT u."organization_id"
    FROM public."ai_usage" u
    LEFT JOIN public."ai_policies" p ON p."organization_id" = u."organization_id"
   WHERE ((u."prompt" IS NOT NULL OR u."output" IS NOT NULL)
          AND u."created_at" < p_now - make_interval(days => COALESCE(p."retention_days", 30)))
      OR (u."status" = 'pending' AND u."created_at" < p_now - make_interval(secs => p_pending_seconds))
   ORDER BY u."organization_id"
   LIMIT p_limit;
  PERFORM set_config('app.ai_retention', 'off', true);
END
$$;
REVOKE ALL ON FUNCTION "plan_ai_retention_due"(timestamptz, integer, integer) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_ai_retention_due"(timestamptz, integer, integer) TO plan_worker;
