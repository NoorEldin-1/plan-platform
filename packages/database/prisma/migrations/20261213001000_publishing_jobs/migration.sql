-- Task 3.6: scheduling and publishing jobs.
--
-- A publisher schedules the APPROVED version of a post (bound to the post revision) for a set of its target
-- accounts at one instant: a "schedule" (UTC instant + the IANA zone and local wall time it was chosen in) and one
-- "job" per target account. The background worker (plan_worker) runs due jobs; every send goes through the
-- idempotent attempt ledger of task 3.4 (social_publish_attempts).
--
-- Model, as for the approval timers (20261212000250): plan_worker gets
--   1. ONE cross-tenant discovery function (which jobs are due / stuck: ids only),
--   2. the narrowest per-tenant privileges for the work itself, inside ordinary tenant transactions under RLS,
--   3. SECURITY DEFINER functions for the writes it may still not make directly: the post lock, settling the post
--      status (through plan_content_system_transition), marking an account for reauthorization (audit row), and
--      reading the grants of the member who scheduled (permission recheck at run time).
--
-- Lock order everywhere (API and worker): the post row first, then its jobs. A material edit (API, post locked)
-- therefore serializes with a worker claim (post locked through plan_publishing_lock_post) without deadlocks.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE "publishing_schedules" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "version_id" UUID NOT NULL,
    "scheduled_at" TIMESTAMPTZ(3) NOT NULL,
    "time_zone" TEXT NOT NULL,
    "local_time" TEXT NOT NULL,
    "utc_offset_minutes" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "test_mode" BOOLEAN NOT NULL DEFAULT false,
    "created_by_membership_id" UUID NOT NULL,
    "cancelled_by_membership_id" UUID,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancel_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "publishing_schedules_pkey" PRIMARY KEY ("id")
);

-- One target of a schedule. status:
--   scheduled               waiting for run_at
--   running                 claimed by a worker (claim_token / claimed_at); the provider call may be in flight
--   retry_wait              transient or rate-limited failure, next try at run_at (backoff + jitter + provider hint)
--   pending_provider        the provider accepted an async job; polled at run_at
--   reconciliation_required the send may or may not have happened; provider lookup (run_at) or manual resolution
--   published | failed | cancelled   final (a failed job can be retried by a publisher, which re-arms it)
CREATE TABLE "publishing_jobs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "version_id" UUID NOT NULL,
    "social_account_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'scheduled',
    "run_at" TIMESTAMPTZ(3),
    "idempotency_key" TEXT NOT NULL,
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "reconcile_count" INTEGER NOT NULL DEFAULT 0,
    "retry_generation" INTEGER NOT NULL DEFAULT 0,
    "claim_token" UUID,
    "claimed_at" TIMESTAMPTZ(3),
    "provider_post_id" TEXT,
    "provider_url" TEXT,
    "last_error_code" TEXT,
    "last_error_message" TEXT,
    "published_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "test_mode" BOOLEAN NOT NULL DEFAULT false,
    "scheduled_by_membership_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "publishing_jobs_pkey" PRIMARY KEY ("id")
);

-- Append-only history of a job: every claim, provider outcome, retry, reconciliation, resolution, cancellation.
-- Messages are sanitized by the writer (no tokens, no provider bodies) and capped.
CREATE TABLE "publishing_job_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "attempt_no" INTEGER NOT NULL DEFAULT 0,
    "from_status" TEXT,
    "to_status" TEXT,
    "code" TEXT,
    "message" TEXT,
    "actor_membership_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "publishing_job_events_pkey" PRIMARY KEY ("id")
);

-- ---------------------------------------------------------------------------
-- 2. Keys and indexes
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX "publishing_schedules_organization_id_id_key" ON "publishing_schedules"("organization_id", "id");
CREATE INDEX "publishing_schedules_organization_id_post_id_idx" ON "publishing_schedules"("organization_id", "post_id");
CREATE UNIQUE INDEX "publishing_jobs_organization_id_id_key" ON "publishing_jobs"("organization_id", "id");
-- the spec's uniqueness: one job per schedule, approved revision and social account
CREATE UNIQUE INDEX "publishing_jobs_schedule_revision_account_key" ON "publishing_jobs"("organization_id", "schedule_id", "revision", "social_account_id");
CREATE UNIQUE INDEX "publishing_jobs_idempotency_key_key" ON "publishing_jobs"("organization_id", "idempotency_key");
-- duplicate prevention: at most one unfinished job per post and account (whatever the schedule) ...
CREATE UNIQUE INDEX "publishing_jobs_one_open_per_target" ON "publishing_jobs"("organization_id", "post_id", "social_account_id")
  WHERE "status" IN ('scheduled', 'running', 'retry_wait', 'pending_provider', 'reconciliation_required');
-- ... and a revision is published at most once per account
CREATE UNIQUE INDEX "publishing_jobs_one_published_per_target" ON "publishing_jobs"("organization_id", "post_id", "revision", "social_account_id")
  WHERE "status" = 'published';
CREATE INDEX "publishing_jobs_organization_id_status_run_at_idx" ON "publishing_jobs"("organization_id", "status", "run_at");
CREATE INDEX "publishing_jobs_organization_id_post_id_idx" ON "publishing_jobs"("organization_id", "post_id");
CREATE INDEX "publishing_jobs_organization_id_schedule_id_idx" ON "publishing_jobs"("organization_id", "schedule_id");
-- the cross-tenant discovery scan
CREATE INDEX "publishing_jobs_due_idx" ON "publishing_jobs"("run_at") WHERE "status" IN ('scheduled', 'retry_wait', 'pending_provider', 'reconciliation_required');
CREATE INDEX "publishing_jobs_running_idx" ON "publishing_jobs"("claimed_at") WHERE "status" = 'running';
CREATE UNIQUE INDEX "publishing_job_events_organization_id_id_key" ON "publishing_job_events"("organization_id", "id");
CREATE INDEX "publishing_job_events_organization_id_job_id_created_at_idx" ON "publishing_job_events"("organization_id", "job_id", "created_at");

-- ---------------------------------------------------------------------------
-- 3. Foreign keys (composite, organization-aware)
-- ---------------------------------------------------------------------------
ALTER TABLE "publishing_schedules" ADD CONSTRAINT "publishing_schedules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "publishing_schedules" ADD CONSTRAINT "publishing_schedules_post_fkey" FOREIGN KEY ("organization_id", "post_id") REFERENCES "content_posts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "publishing_schedules" ADD CONSTRAINT "publishing_schedules_brand_fkey" FOREIGN KEY ("organization_id", "brand_id") REFERENCES "brands"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "publishing_schedules" ADD CONSTRAINT "publishing_schedules_version_fkey" FOREIGN KEY ("organization_id", "version_id") REFERENCES "content_versions"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "publishing_schedules" ADD CONSTRAINT "publishing_schedules_created_by_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "publishing_schedules" ADD CONSTRAINT "publishing_schedules_cancelled_by_fkey" FOREIGN KEY ("organization_id", "cancelled_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "publishing_jobs" ADD CONSTRAINT "publishing_jobs_schedule_fkey" FOREIGN KEY ("organization_id", "schedule_id") REFERENCES "publishing_schedules"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "publishing_jobs" ADD CONSTRAINT "publishing_jobs_post_fkey" FOREIGN KEY ("organization_id", "post_id") REFERENCES "content_posts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "publishing_jobs" ADD CONSTRAINT "publishing_jobs_brand_fkey" FOREIGN KEY ("organization_id", "brand_id") REFERENCES "brands"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "publishing_jobs" ADD CONSTRAINT "publishing_jobs_version_fkey" FOREIGN KEY ("organization_id", "version_id") REFERENCES "content_versions"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "publishing_jobs" ADD CONSTRAINT "publishing_jobs_account_fkey" FOREIGN KEY ("organization_id", "social_account_id") REFERENCES "social_accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "publishing_jobs" ADD CONSTRAINT "publishing_jobs_scheduled_by_fkey" FOREIGN KEY ("organization_id", "scheduled_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "publishing_job_events" ADD CONSTRAINT "publishing_job_events_job_fkey" FOREIGN KEY ("organization_id", "job_id") REFERENCES "publishing_jobs"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "publishing_job_events" ADD CONSTRAINT "publishing_job_events_actor_fkey" FOREIGN KEY ("organization_id", "actor_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ---------------------------------------------------------------------------
-- 4. Checks
-- ---------------------------------------------------------------------------
ALTER TABLE "publishing_schedules"
  ADD CONSTRAINT "publishing_schedules_status" CHECK ("status" IN ('active', 'cancelled', 'invalidated')),
  ADD CONSTRAINT "publishing_schedules_revision_positive" CHECK ("revision" >= 1),
  ADD CONSTRAINT "publishing_schedules_zone_shape" CHECK (length("time_zone") BETWEEN 1 AND 64),
  ADD CONSTRAINT "publishing_schedules_local_time_shape" CHECK ("local_time" ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$'),
  ADD CONSTRAINT "publishing_schedules_offset_range" CHECK ("utc_offset_minutes" BETWEEN -1080 AND 1080),
  ADD CONSTRAINT "publishing_schedules_cancel_reason_len" CHECK ("cancel_reason" IS NULL OR length("cancel_reason") <= 500),
  ADD CONSTRAINT "publishing_schedules_version_positive" CHECK ("version" >= 1);
ALTER TABLE "publishing_jobs"
  ADD CONSTRAINT "publishing_jobs_status" CHECK ("status" IN ('scheduled', 'running', 'retry_wait', 'pending_provider', 'reconciliation_required', 'published', 'failed', 'cancelled')),
  ADD CONSTRAINT "publishing_jobs_revision_positive" CHECK ("revision" >= 1),
  ADD CONSTRAINT "publishing_jobs_counts" CHECK ("attempt_count" >= 0 AND "reconcile_count" >= 0 AND "retry_generation" >= 0),
  ADD CONSTRAINT "publishing_jobs_key_shape" CHECK (length("idempotency_key") BETWEEN 1 AND 200),
  -- a running job is always fenced by its claim
  ADD CONSTRAINT "publishing_jobs_running_is_claimed" CHECK ("status" <> 'running' OR ("claim_token" IS NOT NULL AND "claimed_at" IS NOT NULL)),
  -- waiting states always know when to wake up (reconciliation may wait for a person: run_at NULL)
  ADD CONSTRAINT "publishing_jobs_waiting_has_run_at" CHECK ("status" NOT IN ('scheduled', 'retry_wait', 'pending_provider') OR "run_at" IS NOT NULL),
  ADD CONSTRAINT "publishing_jobs_published_has_time" CHECK ("status" <> 'published' OR "published_at" IS NOT NULL),
  ADD CONSTRAINT "publishing_jobs_message_len" CHECK ("last_error_message" IS NULL OR length("last_error_message") <= 500),
  ADD CONSTRAINT "publishing_jobs_version_positive" CHECK ("version" >= 1);
ALTER TABLE "publishing_job_events"
  ADD CONSTRAINT "publishing_job_events_kind" CHECK ("kind" IN ('scheduled', 'claimed', 'recheck_failed', 'published', 'retry_scheduled', 'pending', 'failed', 'reconciliation_required', 'reconciled', 'lookup_inconclusive', 'stuck_recovered', 'cancelled', 'rescheduled', 'retried', 'resolved', 'superseded')),
  ADD CONSTRAINT "publishing_job_events_message_len" CHECK ("message" IS NULL OR length("message") <= 500),
  ADD CONSTRAINT "publishing_job_events_code_len" CHECK ("code" IS NULL OR length("code") <= 100);

-- A reconciled post that is provably live but whose id could not be linked (Instagram / Threads without a caption)
-- is recorded as published with last_error_code 'metrics_link_pending' (task 3.5); allow exactly that case.
ALTER TABLE "social_publish_attempts" DROP CONSTRAINT "social_publish_attempts_published_has_post";
ALTER TABLE "social_publish_attempts" ADD CONSTRAINT "social_publish_attempts_published_has_post"
  CHECK ("status" <> 'published' OR "provider_post_id" IS NOT NULL OR "last_error_code" = 'metrics_link_pending');

-- ---------------------------------------------------------------------------
-- 5. Triggers
-- ---------------------------------------------------------------------------
CREATE TRIGGER "publishing_schedules_bump_version" BEFORE UPDATE ON "publishing_schedules" FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();
CREATE TRIGGER "publishing_jobs_bump_version" BEFORE UPDATE ON "publishing_jobs" FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();

-- A job's identity (what, where, for which revision) never changes, and a published job is final.
CREATE FUNCTION "plan_publishing_job_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW."schedule_id" IS DISTINCT FROM OLD."schedule_id"
    OR NEW."post_id" IS DISTINCT FROM OLD."post_id"
    OR NEW."brand_id" IS DISTINCT FROM OLD."brand_id"
    OR NEW."revision" IS DISTINCT FROM OLD."revision"
    OR NEW."version_id" IS DISTINCT FROM OLD."version_id"
    OR NEW."social_account_id" IS DISTINCT FROM OLD."social_account_id"
    OR NEW."test_mode" IS DISTINCT FROM OLD."test_mode"
    OR NEW."scheduled_by_membership_id" IS DISTINCT FROM OLD."scheduled_by_membership_id" THEN
    RAISE EXCEPTION 'the target of a publishing job cannot change' USING ERRCODE = '23514';
  END IF;
  -- a new idempotency key (retry generation) only for a job that failed; never under a send that may be in flight
  IF NEW."idempotency_key" IS DISTINCT FROM OLD."idempotency_key" AND OLD."status" <> 'failed' THEN
    RAISE EXCEPTION 'the idempotency key of a % publishing job cannot change', OLD."status" USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IN ('published', 'cancelled') AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'a % publishing job is final', OLD."status" USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "publishing_jobs_guard" BEFORE UPDATE ON "publishing_jobs" FOR EACH ROW EXECUTE FUNCTION "plan_publishing_job_guard"();

-- ---------------------------------------------------------------------------
-- 6. Row-level security
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['publishing_schedules', 'publishing_jobs', 'publishing_job_events']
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

-- Cross-tenant discovery (same trick as plan_outbox_claim / plan_approval_timers_due): a SELECT-only policy for
-- the owner, open only while the discovery function has raised its transaction-local flag.
CREATE POLICY publishing_scan ON "publishing_jobs"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.publishing_scan', true) = 'on');

-- ---------------------------------------------------------------------------
-- 7. Functions
-- ---------------------------------------------------------------------------
-- Which jobs need the worker: due to run (scheduled / retry_wait), due for a provider lookup (pending_provider /
-- reconciliation_required with a wake-up time), or stuck (running, claimed longer than the lease ago, by DB time).
-- Ids only; the worker then works inside the job's tenant transaction.
CREATE FUNCTION "plan_publishing_due"(p_lease_seconds integer, p_limit integer)
  RETURNS TABLE ("organization_id" uuid, "job_id" uuid, "kind" text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_lease_seconds IS NULL OR p_lease_seconds < 1 OR p_lease_seconds > 86400 THEN
    RAISE EXCEPTION 'p_lease_seconds must be between 1 and 86400' USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 500' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.publishing_scan', 'on', true);
  RETURN QUERY
  SELECT x."organization_id", x."job_id", x."kind" FROM (
    SELECT j."organization_id", j."id" AS "job_id",
           CASE WHEN j."status" IN ('scheduled', 'retry_wait') THEN 'run' ELSE 'reconcile' END AS "kind",
           j."run_at" AS "at"
      FROM public."publishing_jobs" j
     WHERE j."status" IN ('scheduled', 'retry_wait', 'pending_provider', 'reconciliation_required')
       AND j."run_at" <= now()
    UNION ALL
    SELECT j."organization_id", j."id", 'stuck', j."claimed_at"
      FROM public."publishing_jobs" j
     WHERE j."status" = 'running'
       AND j."claimed_at" < now() - make_interval(secs => p_lease_seconds)
  ) x
  ORDER BY x."at", x."job_id"
  LIMIT p_limit;
  PERFORM set_config('app.publishing_scan', 'off', true);
END
$$;
REVOKE ALL ON FUNCTION "plan_publishing_due"(integer, integer) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_publishing_due"(integer, integer) TO plan_worker;

-- Locks a post of the CURRENT tenant (FOR UPDATE needs an UPDATE privilege the worker does not have) and returns
-- what the run-time recheck needs. Taken first in every worker transaction that touches a job.
CREATE FUNCTION "plan_publishing_lock_post"(p_org uuid, p_post uuid)
  RETURNS TABLE ("status" text, "revision" integer, "approved_version_id" uuid, "brand_id" uuid)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_ctx uuid := NULLIF(current_setting('app.org_id', true), '')::uuid;
BEGIN
  IF p_org IS NULL OR v_ctx IS DISTINCT FROM p_org THEN
    RAISE EXCEPTION 'the post is not in the current tenant context' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT p."status", p."revision", p."approved_version_id", p."brand_id"
    FROM public."content_posts" p
   WHERE p."organization_id" = p_org AND p."id" = p_post
     FOR UPDATE;
END
$$;
REVOKE ALL ON FUNCTION "plan_publishing_lock_post"(uuid, uuid) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_publishing_lock_post"(uuid, uuid) TO plan_worker;

-- Derives the post status from its jobs of the current revision once none of them is open any more:
--   any failed           -> failed (both outcomes stay visible per target; a publisher retries the failed target)
--   else any published   -> published
--   else (all cancelled) -> approved when still scheduled, failed when sending had started
-- Moves only through plan_content_system_transition (audit + event, publisher state machine). Called by the API and
-- by the worker after every job change, with the post already locked by the caller. Returns the new status, or NULL
-- when nothing changed.
-- Only jobs of the post's CURRENT revision count. That is sound because a new revision exists only after a material
-- edit, which the post state machine allows only while the post is not scheduled/publishing, and the edit hook
-- (invalidateForPost) cancels every pending job of the older revision in the same transaction; running or uncertain
-- jobs cannot exist then. The integration tests assert that an edit leaves no open job of the old revision.
CREATE FUNCTION "plan_publishing_settle_post"(p_org uuid, p_post uuid, p_correlation text)
  RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_ctx uuid := NULLIF(current_setting('app.org_id', true), '')::uuid;
  v_status text;
  v_rev integer;
  v_open integer;
  v_failed integer;
  v_published integer;
  v_to text;
BEGIN
  IF p_org IS NULL OR v_ctx IS DISTINCT FROM p_org THEN
    RAISE EXCEPTION 'the post is not in the current tenant context' USING ERRCODE = '42501';
  END IF;
  SELECT p."status", p."revision" INTO v_status, v_rev
    FROM public."content_posts" p WHERE p."organization_id" = p_org AND p."id" = p_post FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'post not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_status NOT IN ('scheduled', 'publishing') THEN
    RETURN NULL;
  END IF;
  SELECT count(*) FILTER (WHERE j."status" IN ('scheduled', 'running', 'retry_wait', 'pending_provider', 'reconciliation_required')),
         count(*) FILTER (WHERE j."status" = 'failed'),
         count(*) FILTER (WHERE j."status" = 'published')
    INTO v_open, v_failed, v_published
    FROM public."publishing_jobs" j
   WHERE j."organization_id" = p_org AND j."post_id" = p_post AND j."revision" = v_rev;
  IF v_open > 0 THEN
    RETURN NULL;
  END IF;
  IF v_failed > 0 THEN
    v_to := 'failed';
  ELSIF v_published > 0 THEN
    v_to := 'published';
  ELSIF v_status = 'scheduled' THEN
    v_to := 'approved';
  ELSE
    v_to := 'failed';
  END IF;
  IF v_status = 'scheduled' AND v_to IN ('failed', 'published') THEN
    -- a target finished (or failed its recheck) without the post having passed through publishing
    PERFORM public."plan_content_system_transition"(p_org, p_post, 'publishing', v_rev, p_correlation);
  END IF;
  PERFORM public."plan_content_system_transition"(p_org, p_post, v_to, v_rev, p_correlation);
  RETURN v_to;
END
$$;
REVOKE ALL ON FUNCTION "plan_publishing_settle_post"(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "plan_publishing_settle_post"(uuid, uuid, text) TO plan_app, plan_worker;

-- The grants of the member who scheduled a job, for the permission recheck at run time. Only for an ACTIVE
-- membership of the CURRENT tenant; nothing else of the directory is exposed. permission_keys are the stored
-- role permissions (custom roles); system roles are defined by the application catalog through their key.
CREATE FUNCTION "plan_publishing_member_grants"(p_org uuid, p_membership uuid)
  RETURNS TABLE ("user_id" uuid, "grant_id" uuid, "scope_type" text, "scope_id" uuid, "role_key" text, "role_name" text, "is_system" boolean, "permission_keys" text[])
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_ctx uuid := NULLIF(current_setting('app.org_id', true), '')::uuid;
BEGIN
  IF p_org IS NULL OR v_ctx IS DISTINCT FROM p_org THEN
    RAISE EXCEPTION 'the membership is not in the current tenant context' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT m."user_id", g."id", g."scope_type"::text, g."scope_id", r."key", r."name", r."is_system",
         coalesce((SELECT array_agg(pm."key" ORDER BY pm."key")
                     FROM public."role_permissions" rp
                     JOIN public."permissions" pm ON pm."id" = rp."permission_id"
                    WHERE rp."organization_id" = p_org AND rp."role_id" = r."id"), ARRAY[]::text[])
    FROM public."memberships" m
    JOIN public."membership_role_grants" g ON g."organization_id" = m."organization_id" AND g."membership_id" = m."id"
    JOIN public."roles" r ON r."organization_id" = g."organization_id" AND r."id" = g."role_id"
   WHERE m."organization_id" = p_org AND m."id" = p_membership
     AND m."status" = 'active'
     AND g."revoked_at" IS NULL;
END
$$;
REVOKE ALL ON FUNCTION "plan_publishing_member_grants"(uuid, uuid) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_publishing_member_grants"(uuid, uuid) TO plan_worker;

-- Marks an account "reauthorization required" and writes its audit row, ONLY for the caller that still holds the
-- account lease (the per-account lock row). A holder whose lease lapsed (another process took the lock) cannot
-- overwrite the newer holder's outcome. Returns false when the lease is not held. Actor: app.user_id when set
-- (API), NULL (system) for the worker.
CREATE FUNCTION "plan_social_account_mark_reauth"(p_org uuid, p_account uuid, p_reason text, p_owner text)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_ctx uuid := NULLIF(current_setting('app.org_id', true), '')::uuid;
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_count integer;
BEGIN
  IF p_org IS NULL OR v_ctx IS DISTINCT FROM p_org THEN
    RAISE EXCEPTION 'the account is not in the current tenant context' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR length(p_reason) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'a reason of 1 to 100 characters is required' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public."social_account_locks" l
    WHERE l."organization_id" = p_org AND l."social_account_id" = p_account
      AND l."owner" = p_owner AND l."lease_until" > now()
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  UPDATE public."social_accounts" SET "status" = 'reauthorization_required', "last_error_code" = p_reason, "updated_at" = now()
   WHERE "organization_id" = p_org AND "id" = p_account AND "status" = 'connected';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count > 0 THEN
    INSERT INTO public."audit_logs" ("organization_id", "actor_user_id", "operation", "resource_type", "resource_id", "summary", "outcome")
    VALUES (p_org, v_user, 'social_account.reauthorization_required', 'social_account', p_account,
            jsonb_build_object('reason', p_reason), 'success');
  END IF;
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION "plan_social_account_mark_reauth"(uuid, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "plan_social_account_mark_reauth"(uuid, uuid, text, text) TO plan_app, plan_worker;

-- Alerts the member who scheduled a job that it failed or needs reconciliation (spec: "posts an alert on failure or
-- uncertainty"). The worker composes the localized content (validated by @plan/notifications); this function pins
-- the event type to the two publishing alerts, the resource to the job, and resolves the ONE recipient itself (the
-- scheduler, only while an active member), then raises the ordinary notification.requested outbox event. Returns
-- false when there is nobody to alert.
CREATE FUNCTION "plan_publishing_alert"(p_org uuid, p_job uuid, p_content jsonb)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_ctx uuid := NULLIF(current_setting('app.org_id', true), '')::uuid;
  v_recipient jsonb;
  v_org_name text;
BEGIN
  IF p_org IS NULL OR v_ctx IS DISTINCT FROM p_org THEN
    RAISE EXCEPTION 'the job is not in the current tenant context' USING ERRCODE = '42501';
  END IF;
  IF p_content IS NULL OR jsonb_typeof(p_content) <> 'object'
     OR (p_content ->> 'eventType') NOT IN ('publishing.job.failed', 'publishing.job.reconciliation_required')
     OR p_content ? 'recipients' OR p_content ? 'version' OR p_content ? 'organizationName'
     OR (p_content -> 'resource') IS DISTINCT FROM jsonb_build_object('type', 'publishing_job', 'id', p_job::text) THEN
    RAISE EXCEPTION 'only publishing job alerts about this job may be raised here' USING ERRCODE = '22023';
  END IF;
  SELECT jsonb_build_object('userId', u."id", 'email', u."email",
                            'locale', CASE WHEN u."locale" IN ('en', 'ar') THEN u."locale" ELSE 'en' END)
    INTO v_recipient
    FROM public."publishing_jobs" j
    JOIN public."memberships" m ON m."organization_id" = j."organization_id" AND m."id" = j."scheduled_by_membership_id"
    JOIN public."users" u ON u."id" = m."user_id"
   WHERE j."organization_id" = p_org AND j."id" = p_job AND m."status" = 'active';
  IF v_recipient IS NULL THEN
    RETURN false;
  END IF;
  SELECT o."name" INTO v_org_name FROM public."organizations" o WHERE o."id" = p_org;
  INSERT INTO public."outbox_events" ("organization_id", "event_type", "resource_id", "payload")
  VALUES (p_org, 'notification.requested', p_job,
          p_content || jsonb_build_object('version', 1, 'recipients', jsonb_build_array(v_recipient))
                    || CASE WHEN v_org_name IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('organizationName', v_org_name) END);
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION "plan_publishing_alert"(uuid, uuid, jsonb) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_publishing_alert"(uuid, uuid, jsonb) TO plan_worker;

REVOKE ALL ON FUNCTION "plan_publishing_job_guard"() FROM PUBLIC, plan_app, plan_worker;

-- ---------------------------------------------------------------------------
-- 8. Grants: explicit, nothing by default
-- ---------------------------------------------------------------------------
REVOKE ALL ON "publishing_schedules", "publishing_jobs", "publishing_job_events" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE ON "publishing_schedules", "publishing_jobs" TO plan_app;
GRANT SELECT, INSERT ON "publishing_job_events" TO plan_app;

-- The worker: reads schedules, reads and advances jobs (never their target: see the guard), appends job events.
GRANT SELECT ON "publishing_schedules" TO plan_worker;
GRANT SELECT ON "publishing_jobs" TO plan_worker;
GRANT UPDATE ("status", "run_at", "attempt_count", "reconcile_count", "claim_token", "claimed_at",
              "provider_post_id", "provider_url", "last_error_code", "last_error_message", "published_at",
              "finished_at", "updated_at")
  ON "publishing_jobs" TO plan_worker;
GRANT SELECT, INSERT ON "publishing_job_events" TO plan_worker;

-- Social accounts for the send itself: read the account (tokens are sealed), save refreshed tokens (column grant,
-- lease-checked by the store), the per-account lease rows, and the attempt ledger. Status moves go through
-- plan_social_account_mark_reauth; the worker can never connect, disconnect or reassign an account.
GRANT SELECT ON "social_accounts" TO plan_worker;
GRANT UPDATE ("access_token_enc", "refresh_token_enc", "token_expires_at", "last_error_code", "updated_at")
  ON "social_accounts" TO plan_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON "social_account_locks" TO plan_worker;
GRANT SELECT, INSERT, UPDATE ON "social_publish_attempts" TO plan_worker;
-- (media of the frozen version: plan_worker already reads "files", granted with the scan pipeline)
