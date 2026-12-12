-- Task 3.4: social connector framework. Connected social accounts (tokens encrypted by the application, AES-256-GCM,
-- never readable through any API), OAuth authorization transactions (state hashed, PKCE verifier encrypted, single
-- use) and the publish-attempt ledger (idempotency per account + key; uncertain sends stay in reconciliation).
-- brand_id is a plain nullable column WITHOUT a foreign key: brands arrive with task 3.1 and add the constraint then.

CREATE TABLE "social_accounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "account_type" TEXT NOT NULL,
    "provider_account_id" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "handle" TEXT,
    "status" TEXT NOT NULL DEFAULT 'connected',
    "scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "access_token_enc" TEXT,
    "refresh_token_enc" TEXT,
    "token_expires_at" TIMESTAMPTZ(3),
    "test_mode" BOOLEAN NOT NULL DEFAULT false,
    "brand_id" UUID,
    "connected_by_membership_id" UUID NOT NULL,
    "connected_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disconnected_at" TIMESTAMPTZ(3),
    "last_error_code" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_accounts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "social_accounts_organization_id_id_key" ON "social_accounts"("organization_id", "id");
CREATE UNIQUE INDEX "social_accounts_provider_account_key" ON "social_accounts"("organization_id", "provider", "provider_account_id");
CREATE INDEX "social_accounts_organization_id_status_idx" ON "social_accounts"("organization_id", "status");
CREATE INDEX "social_accounts_organization_id_brand_id_idx" ON "social_accounts"("organization_id", "brand_id");

ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_connected_by_fkey" FOREIGN KEY ("organization_id", "connected_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "social_accounts"
  ADD CONSTRAINT "social_accounts_provider_known" CHECK ("provider" IN ('facebook', 'instagram', 'linkedin', 'tiktok', 'x', 'youtube', 'threads', 'pinterest', 'google_business', 'mock')),
  ADD CONSTRAINT "social_accounts_status_known" CHECK ("status" IN ('connected', 'reauthorization_required', 'disconnected')),
  ADD CONSTRAINT "social_accounts_mock_is_test" CHECK (("provider" = 'mock') = "test_mode"),
  ADD CONSTRAINT "social_accounts_display_name_not_blank" CHECK (length(btrim("display_name")) > 0 AND length("display_name") <= 200),
  -- A disconnected account keeps no credentials.
  ADD CONSTRAINT "social_accounts_disconnected_has_no_tokens" CHECK ("status" <> 'disconnected' OR ("access_token_enc" IS NULL AND "refresh_token_enc" IS NULL)),
  ADD CONSTRAINT "social_accounts_tokens_are_blobs" CHECK (
    ("access_token_enc" IS NULL OR "access_token_enc" LIKE 'v1.%')
    AND ("refresh_token_enc" IS NULL OR "refresh_token_enc" LIKE 'v1.%')
  ),
  ADD CONSTRAINT "social_accounts_version_positive" CHECK ("version" >= 1);

CREATE TRIGGER "social_accounts_bump_version" BEFORE UPDATE ON "social_accounts"
  FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();

CREATE TABLE "social_oauth_transactions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "initiated_by_user_id" UUID NOT NULL,
    "initiated_by_membership_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "state_hash" TEXT NOT NULL,
    "code_verifier_enc" TEXT NOT NULL,
    "redirect_uri" TEXT NOT NULL,
    "brand_id" UUID,
    "reauthorize_account_id" UUID,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "consumed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_oauth_transactions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "social_oauth_transactions_organization_id_id_key" ON "social_oauth_transactions"("organization_id", "id");
CREATE UNIQUE INDEX "social_oauth_transactions_state_hash_key" ON "social_oauth_transactions"("state_hash");
CREATE INDEX "social_oauth_transactions_organization_id_expires_at_idx" ON "social_oauth_transactions"("organization_id", "expires_at");

ALTER TABLE "social_oauth_transactions" ADD CONSTRAINT "social_oauth_transactions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "social_oauth_transactions" ADD CONSTRAINT "social_oauth_transactions_membership_fkey" FOREIGN KEY ("organization_id", "initiated_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "social_oauth_transactions" ADD CONSTRAINT "social_oauth_transactions_account_fkey" FOREIGN KEY ("organization_id", "reauthorize_account_id") REFERENCES "social_accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "social_oauth_transactions"
  ADD CONSTRAINT "social_oauth_transactions_state_hash_shape" CHECK ("state_hash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "social_oauth_transactions_verifier_is_blob" CHECK ("code_verifier_enc" LIKE 'v1.%'),
  ADD CONSTRAINT "social_oauth_transactions_expiry_after_creation" CHECK ("expires_at" > "created_at");

CREATE TABLE "social_publish_attempts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "social_account_id" UUID NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "payload_hash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'in_flight',
    "attempt_count" INTEGER NOT NULL DEFAULT 1,
    "provider_post_id" TEXT,
    "provider_job_id" TEXT,
    "provider_url" TEXT,
    "retry_after" TIMESTAMPTZ(3),
    "claimed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error_code" TEXT,
    "resolved_by_membership_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_publish_attempts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "social_publish_attempts_organization_id_id_key" ON "social_publish_attempts"("organization_id", "id");
CREATE UNIQUE INDEX "social_publish_attempts_key_key" ON "social_publish_attempts"("organization_id", "social_account_id", "idempotency_key");
CREATE INDEX "social_publish_attempts_organization_id_status_idx" ON "social_publish_attempts"("organization_id", "status");

ALTER TABLE "social_publish_attempts" ADD CONSTRAINT "social_publish_attempts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "social_publish_attempts" ADD CONSTRAINT "social_publish_attempts_account_fkey" FOREIGN KEY ("organization_id", "social_account_id") REFERENCES "social_accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "social_publish_attempts" ADD CONSTRAINT "social_publish_attempts_resolved_by_fkey" FOREIGN KEY ("organization_id", "resolved_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "social_publish_attempts"
  ADD CONSTRAINT "social_publish_attempts_status_known" CHECK ("status" IN ('in_flight', 'published', 'pending', 'retryable', 'failed', 'reconciliation_required')),
  ADD CONSTRAINT "social_publish_attempts_key_not_blank" CHECK (length("idempotency_key") BETWEEN 1 AND 200),
  ADD CONSTRAINT "social_publish_attempts_count_positive" CHECK ("attempt_count" >= 1),
  ADD CONSTRAINT "social_publish_attempts_published_has_post" CHECK ("status" <> 'published' OR "provider_post_id" IS NOT NULL),
  ADD CONSTRAINT "social_publish_attempts_version_positive" CHECK ("version" >= 1);

CREATE TRIGGER "social_publish_attempts_bump_version" BEFORE UPDATE ON "social_publish_attempts"
  FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();

-- Refresh lease: a row per account while a token refresh / revoke is running. It replaces a long-held transaction:
-- the holder works with short transactions around the provider call, and a crashed holder simply lets the lease lapse.
CREATE TABLE "social_account_locks" (
    "organization_id" UUID NOT NULL,
    "social_account_id" UUID NOT NULL,
    "owner" TEXT NOT NULL,
    "lease_until" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "social_account_locks_pkey" PRIMARY KEY ("organization_id", "social_account_id")
);

ALTER TABLE "social_account_locks" ADD CONSTRAINT "social_account_locks_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "social_account_locks" ADD CONSTRAINT "social_account_locks_account_fkey" FOREIGN KEY ("organization_id", "social_account_id") REFERENCES "social_accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "social_account_locks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_account_locks" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "social_account_locks"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- RLS: tenant isolation on all three tables.
ALTER TABLE "social_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_accounts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "social_accounts"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

ALTER TABLE "social_oauth_transactions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_oauth_transactions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "social_oauth_transactions"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

ALTER TABLE "social_publish_attempts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_publish_attempts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "social_publish_attempts"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Grants: explicit, nothing by default. The worker gets its grants with the publishing jobs task.
REVOKE ALL ON "social_accounts", "social_oauth_transactions", "social_publish_attempts" FROM PUBLIC, plan_app, plan_worker;
REVOKE ALL ON "social_account_locks" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON "social_account_locks" TO plan_app;
GRANT SELECT, INSERT, UPDATE ON "social_accounts" TO plan_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "social_oauth_transactions" TO plan_app;
GRANT SELECT, INSERT, UPDATE ON "social_publish_attempts" TO plan_app;
