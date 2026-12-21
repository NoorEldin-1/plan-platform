-- Plan Assistant (agent): conversations, their messages and the write actions waiting for the user's confirmation.
--
-- Isolation model: private to the user who owns the conversation. The policy needs app.org_id AND app.user_id (an
-- administrator cannot read a colleague's conversations either). The retention worker learns which users have idle
-- conversations from a SECURITY DEFINER discovery function, then deletes inside each user's own context; it never
-- reads content columns.
-- New tables only: no existing row or column is touched.

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE "ai_conversations" (
  "id"              UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID           NOT NULL,
  "user_id"         UUID           NOT NULL,
  "title"           TEXT           NOT NULL,
  "created_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "ai_conversations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ai_conversations_organization_id_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "ai_conversations_org_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ai_conversations_member_fkey" FOREIGN KEY ("organization_id", "user_id")
    REFERENCES "memberships" ("organization_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ai_conversations_title_len" CHECK (length("title") BETWEEN 1 AND 200)
);
CREATE INDEX "ai_conversations_owner_idx"
  ON "ai_conversations" ("organization_id", "user_id", "updated_at" DESC);

CREATE TABLE "ai_conversation_messages" (
  "id"              UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID           NOT NULL,
  "conversation_id" UUID           NOT NULL,
  "user_id"         UUID           NOT NULL,
  "role"            TEXT           NOT NULL,
  "content"         JSONB          NOT NULL,
  "tool_name"       TEXT,
  "created_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "ai_conversation_messages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ai_conversation_messages_organization_id_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "ai_conversation_messages_conversation_fkey" FOREIGN KEY ("organization_id", "conversation_id")
    REFERENCES "ai_conversations" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ai_conversation_messages_role_known" CHECK ("role" IN ('user', 'assistant', 'tool')),
  CONSTRAINT "ai_conversation_messages_content_bounded"
    CHECK (jsonb_typeof("content") = 'object' AND pg_column_size("content") <= 131072),
  CONSTRAINT "ai_conversation_messages_tool_shape"
    CHECK ("tool_name" IS NULL OR "tool_name" ~ '^[a-z][a-z0-9_]{0,63}$')
);
CREATE INDEX "ai_conversation_messages_thread_idx"
  ON "ai_conversation_messages" ("organization_id", "conversation_id", "created_at", "id");

CREATE TABLE "ai_pending_actions" (
  "id"              UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID           NOT NULL,
  "conversation_id" UUID           NOT NULL,
  "user_id"         UUID           NOT NULL,
  "tool"            TEXT           NOT NULL,
  "args"            JSONB          NOT NULL,
  "summary"         TEXT           NOT NULL,
  "status"          TEXT           NOT NULL DEFAULT 'pending',
  "result"          JSONB,
  "expires_at"      TIMESTAMPTZ(3) NOT NULL,
  "created_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "decided_at"      TIMESTAMPTZ(3),
  CONSTRAINT "ai_pending_actions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ai_pending_actions_organization_id_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "ai_pending_actions_conversation_fkey" FOREIGN KEY ("organization_id", "conversation_id")
    REFERENCES "ai_conversations" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ai_pending_actions_status_known"
    CHECK ("status" IN ('pending', 'running', 'confirmed', 'rejected', 'expired', 'failed')),
  CONSTRAINT "ai_pending_actions_tool_shape" CHECK ("tool" ~ '^[a-z][a-z0-9_]{0,63}$'),
  CONSTRAINT "ai_pending_actions_args_bounded"
    CHECK (jsonb_typeof("args") = 'object' AND pg_column_size("args") <= 65536),
  CONSTRAINT "ai_pending_actions_summary_len" CHECK (length("summary") BETWEEN 1 AND 1000),
  CONSTRAINT "ai_pending_actions_expiry_after_create" CHECK ("expires_at" > "created_at"),
  CONSTRAINT "ai_pending_actions_decided_shape"
    CHECK (("status" IN ('pending', 'running')) = ("decided_at" IS NULL))
);
CREATE INDEX "ai_pending_actions_conversation_idx"
  ON "ai_pending_actions" ("organization_id", "conversation_id", "created_at");

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Row level security: only the acting user's rows (app.org_id AND app.user_id), for the API and the worker alike.
-- ---------------------------------------------------------------------------------------------------------------
ALTER TABLE "ai_conversations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_conversations" FORCE ROW LEVEL SECURITY;
ALTER TABLE "ai_conversation_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_conversation_messages" FORCE ROW LEVEL SECURITY;
ALTER TABLE "ai_pending_actions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_pending_actions" FORCE ROW LEVEL SECURITY;

CREATE POLICY owner_only ON "ai_conversations" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
     AND "user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
     AND "user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid);
CREATE POLICY owner_only ON "ai_conversation_messages" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
     AND "user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
     AND "user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid);
CREATE POLICY owner_only ON "ai_pending_actions" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
     AND "user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
     AND "user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid);

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Grants.
--    plan_app: writes the thread (messages are append-only), moves an action's status exactly once.
--    plan_worker: retention only; reads the columns it decides on and deletes whole idle conversations.
-- ---------------------------------------------------------------------------------------------------------------
REVOKE ALL ON "ai_conversations", "ai_conversation_messages", "ai_pending_actions" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT ON "ai_conversations" TO plan_app;
GRANT UPDATE ("title", "updated_at") ON "ai_conversations" TO plan_app;
GRANT SELECT, INSERT ON "ai_conversation_messages" TO plan_app;
GRANT SELECT, INSERT ON "ai_pending_actions" TO plan_app;
GRANT UPDATE ("status", "result", "decided_at") ON "ai_pending_actions" TO plan_app;

GRANT SELECT ("id", "organization_id", "user_id", "updated_at"), DELETE ON "ai_conversations" TO plan_worker;
GRANT SELECT ("id", "organization_id", "conversation_id", "user_id"), DELETE ON "ai_conversation_messages" TO plan_worker;
GRANT SELECT ("id", "organization_id", "conversation_id", "user_id"), DELETE ON "ai_pending_actions" TO plan_worker;

-- ---------------------------------------------------------------------------------------------------------------
-- 4. Retention discovery also finds organizations with idle conversations past their AI retention.
-- ---------------------------------------------------------------------------------------------------------------
CREATE POLICY ai_retention_scan ON "ai_conversations"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.ai_retention', true) = 'on');

CREATE OR REPLACE FUNCTION "plan_ai_retention_due"(p_now timestamptz, p_pending_seconds integer, p_limit integer)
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
  SELECT due."org"
    FROM (
      SELECT u."organization_id" AS "org"
        FROM public."ai_usage" u
        LEFT JOIN public."ai_policies" p ON p."organization_id" = u."organization_id"
       WHERE ((u."prompt" IS NOT NULL OR u."output" IS NOT NULL)
              AND u."created_at" < p_now - make_interval(days => COALESCE(p."retention_days", 30)))
          OR (u."status" = 'pending' AND u."created_at" < p_now - make_interval(secs => p_pending_seconds))
      UNION
      SELECT pr."organization_id" AS "org"
        FROM public."ai_proposals" pr
        LEFT JOIN public."ai_policies" p ON p."organization_id" = pr."organization_id"
       WHERE pr."payload_purged_at" IS NULL
         AND ((pr."status" IN ('applied', 'rejected', 'failed')
               AND pr."decided_at" < p_now - make_interval(days => COALESCE(p."retention_days", 30)))
           OR (pr."status" IN ('pending', 'applying')
               AND pr."expires_at" < p_now - make_interval(days => COALESCE(p."retention_days", 30))))
      UNION
      -- an idle conversation is kept at least one hour (retention 0 must not cut a conversation in progress)
      SELECT c."organization_id" AS "org"
        FROM public."ai_conversations" c
        LEFT JOIN public."ai_policies" p ON p."organization_id" = c."organization_id"
       WHERE c."updated_at" < p_now - GREATEST(make_interval(days => COALESCE(p."retention_days", 30)),
                                               make_interval(hours => 1))
    ) due
   ORDER BY due."org"
   LIMIT p_limit;
  PERFORM set_config('app.ai_retention', 'off', true);
END
$$;

-- Users of one organization that have idle conversations past the AI retention (user ids only). The worker then
-- deletes them inside each user's own RLS context.
CREATE OR REPLACE FUNCTION "plan_ai_conversation_owners_due"(p_org uuid, p_now timestamptz)
  RETURNS TABLE ("user_id" uuid)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_org IS NULL OR p_now IS NULL THEN
    RAISE EXCEPTION 'p_org and p_now are required' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.ai_retention', 'on', true);
  RETURN QUERY
  SELECT DISTINCT c."user_id"
    FROM public."ai_conversations" c
    LEFT JOIN public."ai_policies" p ON p."organization_id" = c."organization_id"
   WHERE c."organization_id" = p_org
     AND c."updated_at" < p_now - GREATEST(make_interval(days => COALESCE(p."retention_days", 30)),
                                           make_interval(hours => 1))
   ORDER BY c."user_id"
   LIMIT 500;
  PERFORM set_config('app.ai_retention', 'off', true);
END
$$;
REVOKE ALL ON FUNCTION "plan_ai_conversation_owners_due"(uuid, timestamptz) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_ai_conversation_owners_due"(uuid, timestamptz) TO plan_worker;
