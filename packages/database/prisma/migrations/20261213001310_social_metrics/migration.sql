-- Task 3.7b: provider metrics read model (spec "Marketing analytics": social_metrics carry provider, account, snapshot
-- time, source window and metric name; provider event ids support ingestion deduplication).
-- Rows are written by the metrics ingestion (worker role) and read by the Studio analytics screen. A published post
-- whose provider id is unknown (`metrics_link_pending`) has no rows: its id is never guessed.

CREATE TABLE "social_metrics" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "social_account_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "provider_post_id" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "snapshot_at" TIMESTAMPTZ(3) NOT NULL,
    "window_start" TIMESTAMPTZ(3),
    "window_end" TIMESTAMPTZ(3),
    "provider_event_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_metrics_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "social_metrics_organization_id_id_key" ON "social_metrics"("organization_id", "id");
-- One reading per post, metric and snapshot: re-delivered API pages and webhooks do not duplicate.
CREATE UNIQUE INDEX "social_metrics_snapshot_key" ON "social_metrics"("organization_id", "social_account_id", "provider_post_id", "metric", "snapshot_at");
CREATE UNIQUE INDEX "social_metrics_event_key" ON "social_metrics"("organization_id", "social_account_id", "provider_event_id") WHERE "provider_event_id" IS NOT NULL;
CREATE INDEX "social_metrics_organization_id_account_idx" ON "social_metrics"("organization_id", "social_account_id", "snapshot_at");

ALTER TABLE "social_metrics" ADD CONSTRAINT "social_metrics_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "social_metrics" ADD CONSTRAINT "social_metrics_account_fkey" FOREIGN KEY ("organization_id", "social_account_id") REFERENCES "social_accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "social_metrics"
  ADD CONSTRAINT "social_metrics_metric_not_blank" CHECK (length(btrim("metric")) BETWEEN 1 AND 100),
  ADD CONSTRAINT "social_metrics_post_not_blank" CHECK (length(btrim("provider_post_id")) BETWEEN 1 AND 200),
  ADD CONSTRAINT "social_metrics_value_finite" CHECK ("value" = "value" AND "value" > -1e18 AND "value" < 1e18),
  ADD CONSTRAINT "social_metrics_window_ordered" CHECK ("window_start" IS NULL OR "window_end" IS NULL OR "window_start" <= "window_end");

ALTER TABLE "social_metrics" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_metrics" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "social_metrics"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Grants: the API only reads; the worker (ingestion) appends. Readings are never edited.
REVOKE ALL ON "social_metrics" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT ON "social_metrics" TO plan_app;
GRANT SELECT, INSERT ON "social_metrics" TO plan_worker;

-- ---------------------------------------------------------------------------
-- Metrics pull state (worker): one row per account. It makes the pull periodic, idempotent per window, rate-limit
-- aware (`next_pull_at` honours a provider's Retry-After) and records why an account was skipped (capability not
-- verified, no adapter, reauthorization needed) instead of re-trying it on every scan.
-- ---------------------------------------------------------------------------
CREATE TABLE "social_metric_pulls" (
    "organization_id" UUID NOT NULL,
    "social_account_id" UUID NOT NULL,
    "last_attempt_at" TIMESTAMPTZ(3) NOT NULL,
    "next_pull_at" TIMESTAMPTZ(3) NOT NULL,
    "last_status" TEXT NOT NULL,
    "last_error_code" TEXT,
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "readings_stored" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "social_metric_pulls_pkey" PRIMARY KEY ("organization_id", "social_account_id")
);

ALTER TABLE "social_metric_pulls" ADD CONSTRAINT "social_metric_pulls_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "social_metric_pulls" ADD CONSTRAINT "social_metric_pulls_account_fkey" FOREIGN KEY ("organization_id", "social_account_id") REFERENCES "social_accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "social_metric_pulls"
  ADD CONSTRAINT "social_metric_pulls_status_known" CHECK ("last_status" IN ('ok', 'rate_limited', 'transient', 'skipped_capability', 'skipped_no_adapter', 'skipped_not_connected', 'reauthorization_required', 'failed')),
  ADD CONSTRAINT "social_metric_pulls_counts" CHECK ("consecutive_failures" >= 0 AND "readings_stored" >= 0);

ALTER TABLE "social_metric_pulls" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_metric_pulls" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "social_metric_pulls"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Cross-tenant discovery for the worker (same trick as plan_publishing_due): SELECT-only policies for the owner, open
-- only while the discovery function has raised its transaction-local flag.
CREATE POLICY metrics_scan ON "social_metric_pulls"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.metrics_scan', true) = 'on');

REVOKE ALL ON "social_metric_pulls" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT ON "social_metric_pulls" TO plan_app;
GRANT SELECT, INSERT, UPDATE ON "social_metric_pulls" TO plan_worker;

-- Accounts whose published posts need a metrics pull: never pulled, due (`next_pull_at`, which carries rate-limit
-- backoff), or a post was published after the last successful pull (at most one pull per `p_min_gap_seconds`).
-- Only posts that have a provider id count: a post without one (`metrics_link_pending`) is never guessed at.
CREATE FUNCTION "plan_metrics_due"(p_lookback_days integer, p_min_gap_seconds integer, p_limit integer)
  RETURNS TABLE ("organization_id" uuid, "social_account_id" uuid)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_lookback_days IS NULL OR p_lookback_days < 1 OR p_lookback_days > 365 THEN
    RAISE EXCEPTION 'p_lookback_days must be between 1 and 365' USING ERRCODE = '22023';
  END IF;
  IF p_min_gap_seconds IS NULL OR p_min_gap_seconds < 0 OR p_min_gap_seconds > 86400 THEN
    RAISE EXCEPTION 'p_min_gap_seconds must be between 0 and 86400' USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 500' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.publishing_scan', 'on', true);
  PERFORM set_config('app.metrics_scan', 'on', true);
  RETURN QUERY
  SELECT x."organization_id", x."social_account_id" FROM (
    SELECT j."organization_id", j."social_account_id", max(j."published_at") AS "newest",
           p."last_attempt_at", p."next_pull_at", p."last_status"
      FROM public."publishing_jobs" j
      LEFT JOIN public."social_metric_pulls" p
        ON p."organization_id" = j."organization_id" AND p."social_account_id" = j."social_account_id"
     WHERE j."status" = 'published'
       AND j."provider_post_id" IS NOT NULL
       AND j."published_at" > now() - make_interval(days => p_lookback_days)
     GROUP BY j."organization_id", j."social_account_id", p."last_attempt_at", p."next_pull_at", p."last_status"
  ) x
  WHERE x."last_attempt_at" IS NULL
     OR x."next_pull_at" <= now()
     OR (x."last_status" = 'ok' AND x."newest" > x."last_attempt_at"
         AND x."last_attempt_at" <= now() - make_interval(secs => p_min_gap_seconds))
  ORDER BY x."last_attempt_at" NULLS FIRST, x."social_account_id"
  LIMIT p_limit;
  PERFORM set_config('app.metrics_scan', 'off', true);
  PERFORM set_config('app.publishing_scan', 'off', true);
END
$$;
REVOKE ALL ON FUNCTION "plan_metrics_due"(integer, integer, integer) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_metrics_due"(integer, integer, integer) TO plan_worker;
