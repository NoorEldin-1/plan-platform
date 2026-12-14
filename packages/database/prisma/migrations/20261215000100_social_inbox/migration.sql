-- Fix wave 2 / Task D: community inbox (spec: "Read metrics and inbox: fetch supported metrics or conversation events
-- with pagination, deduplicate API or webhook updates"). The worker polls each connected account whose provider
-- exposes comments or messages and appends the events here; the API lists them and lets a publisher assign or close
-- one. Nothing is ever sent to a provider from here. Deduplication is the unique provider event id per account, so a
-- re-delivered page or a webhook never doubles an item.

CREATE TABLE "social_inbox_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "social_account_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "provider_event_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "assignee_membership_id" UUID,
    "handled_by_membership_id" UUID,
    "handled_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_inbox_items_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "social_inbox_items_organization_id_id_key" ON "social_inbox_items"("organization_id", "id");
CREATE UNIQUE INDEX "social_inbox_items_event_key" ON "social_inbox_items"("organization_id", "social_account_id", "provider_event_id");
CREATE INDEX "social_inbox_items_list_idx" ON "social_inbox_items"("organization_id", "status", "occurred_at" DESC);
CREATE INDEX "social_inbox_items_account_idx" ON "social_inbox_items"("organization_id", "social_account_id", "occurred_at" DESC);

ALTER TABLE "social_inbox_items" ADD CONSTRAINT "social_inbox_items_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "social_inbox_items" ADD CONSTRAINT "social_inbox_items_account_fkey" FOREIGN KEY ("organization_id", "social_account_id") REFERENCES "social_accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "social_inbox_items" ADD CONSTRAINT "social_inbox_items_assignee_fkey" FOREIGN KEY ("organization_id", "assignee_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "social_inbox_items" ADD CONSTRAINT "social_inbox_items_handler_fkey" FOREIGN KEY ("organization_id", "handled_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "social_inbox_items"
  ADD CONSTRAINT "social_inbox_items_kind_known" CHECK ("kind" IN ('comment', 'message', 'mention')),
  ADD CONSTRAINT "social_inbox_items_status_known" CHECK ("status" IN ('open', 'done')),
  ADD CONSTRAINT "social_inbox_items_event_not_blank" CHECK (length(btrim("provider_event_id")) BETWEEN 1 AND 300),
  ADD CONSTRAINT "social_inbox_items_author_len" CHECK (length("author") BETWEEN 1 AND 200),
  ADD CONSTRAINT "social_inbox_items_body_len" CHECK (length("body") <= 10000),
  ADD CONSTRAINT "social_inbox_items_done_consistent" CHECK (("status" = 'done') = ("handled_at" IS NOT NULL));

ALTER TABLE "social_inbox_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_inbox_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "social_inbox_items"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- The worker appends events; the API reads them and changes only the handling fields (never the provider content).
REVOKE ALL ON "social_inbox_items" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT ON "social_inbox_items" TO plan_app;
GRANT UPDATE ("status", "assignee_membership_id", "handled_by_membership_id", "handled_at", "version", "updated_at")
  ON "social_inbox_items" TO plan_app;
GRANT SELECT, INSERT ON "social_inbox_items" TO plan_worker;

-- ---------------------------------------------------------------------------
-- Poll state (worker): one row per account. Periodic, idempotent, rate-limit aware, and it records why an account was
-- skipped (capability not verified or unsupported, no adapter, reauthorization needed) instead of retrying it on every
-- scan. The Studio inbox shows this reason next to the account.
-- ---------------------------------------------------------------------------
CREATE TABLE "social_inbox_pulls" (
    "organization_id" UUID NOT NULL,
    "social_account_id" UUID NOT NULL,
    "last_attempt_at" TIMESTAMPTZ(3) NOT NULL,
    "next_pull_at" TIMESTAMPTZ(3) NOT NULL,
    "last_status" TEXT NOT NULL,
    "last_error_code" TEXT,
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "items_stored" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "social_inbox_pulls_pkey" PRIMARY KEY ("organization_id", "social_account_id")
);

ALTER TABLE "social_inbox_pulls" ADD CONSTRAINT "social_inbox_pulls_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "social_inbox_pulls" ADD CONSTRAINT "social_inbox_pulls_account_fkey" FOREIGN KEY ("organization_id", "social_account_id") REFERENCES "social_accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "social_inbox_pulls"
  ADD CONSTRAINT "social_inbox_pulls_status_known" CHECK ("last_status" IN ('ok', 'rate_limited', 'transient', 'skipped_capability', 'skipped_no_adapter', 'skipped_not_connected', 'reauthorization_required', 'failed')),
  ADD CONSTRAINT "social_inbox_pulls_counts" CHECK ("consecutive_failures" >= 0 AND "items_stored" >= 0);

ALTER TABLE "social_inbox_pulls" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_inbox_pulls" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "social_inbox_pulls"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Cross-tenant discovery for the worker (same trick as plan_metrics_due): SELECT-only policies for the owner, open only
-- while the discovery function has raised its transaction-local flag.
CREATE POLICY inbox_scan ON "social_inbox_pulls"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.inbox_scan', true) = 'on');
CREATE POLICY inbox_scan ON "social_accounts"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.inbox_scan', true) = 'on');

REVOKE ALL ON "social_inbox_pulls" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT ON "social_inbox_pulls" TO plan_app;
GRANT SELECT, INSERT, UPDATE ON "social_inbox_pulls" TO plan_worker;

-- Connected accounts that were never polled or whose next poll is due (`next_pull_at` carries rate-limit backoff and the
-- recheck interval of skipped accounts). Ids only; the worker then works inside the account's tenant transaction.
CREATE FUNCTION "plan_inbox_due"(p_limit integer)
  RETURNS TABLE ("organization_id" uuid, "social_account_id" uuid)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 500' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.inbox_scan', 'on', true);
  RETURN QUERY
  SELECT a."organization_id", a."id"
    FROM public."social_accounts" a
    LEFT JOIN public."social_inbox_pulls" p
      ON p."organization_id" = a."organization_id" AND p."social_account_id" = a."id"
   WHERE a."status" = 'connected'
     AND (p."social_account_id" IS NULL OR p."next_pull_at" <= now())
   ORDER BY p."last_attempt_at" NULLS FIRST, a."id"
   LIMIT p_limit;
  PERFORM set_config('app.inbox_scan', 'off', true);
END
$$;
REVOKE ALL ON FUNCTION "plan_inbox_due"(integer) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_inbox_due"(integer) TO plan_worker;
