-- Task 2.11: notifications, preferences and delivery records.
--
-- Isolation model:
--   notifications, notification_preferences  -> visible only to their recipient: the policy needs
--       app.org_id AND app.user_id (a user can never read a colleague's inbox, an admin neither).
--       The worker writes a notification with app.user_id set to the RECIPIENT of that one row.
--   notification_deliveries                   -> organization-wide (administrators review failures);
--       the API gates the read endpoint with `org.manage`.
-- Foreign keys are org-aware composites. Nothing here cascades.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE "notifications" (
  "id"                UUID         NOT NULL DEFAULT gen_random_uuid(),
  "organization_id"   UUID         NOT NULL,
  "recipient_user_id" UUID         NOT NULL,
  "event_type"        TEXT         NOT NULL,
  "category"          TEXT         NOT NULL,
  "dedup_key"         TEXT         NOT NULL,
  "title"             JSONB        NOT NULL,
  "body"              JSONB,
  "link"              TEXT,
  "resource_type"     TEXT,
  "resource_id"       UUID,
  "data"              JSONB        NOT NULL DEFAULT '{}',
  "created_at"        TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "read_at"           TIMESTAMPTZ(3),
  CONSTRAINT "notifications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "notifications_org_id_key" UNIQUE ("organization_id", "id"),
  -- DEDUP: one notification per (recipient, event) no matter how often the event is delivered.
  CONSTRAINT "notifications_dedup_key" UNIQUE ("organization_id", "recipient_user_id", "dedup_key"),
  CONSTRAINT "notifications_recipient_member_fkey" FOREIGN KEY ("organization_id", "recipient_user_id")
    REFERENCES "memberships" ("organization_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "notifications_dedup_key_len" CHECK (length("dedup_key") BETWEEN 1 AND 200),
  CONSTRAINT "notifications_event_type_shape" CHECK ("event_type" ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$' AND length("event_type") <= 100),
  CONSTRAINT "notifications_category_shape" CHECK ("category" ~ '^[a-z][a-z0-9_]{0,39}$'),
  CONSTRAINT "notifications_title_shape" CHECK (jsonb_typeof("title") = 'object' AND jsonb_typeof("title"->'en') = 'string'),
  CONSTRAINT "notifications_body_shape" CHECK ("body" IS NULL OR (jsonb_typeof("body") = 'object' AND jsonb_typeof("body"->'en') = 'string')),
  -- App-relative links only: an absolute or protocol-relative URL would be an open redirect.
  CONSTRAINT "notifications_link_relative" CHECK ("link" IS NULL OR ("link" ~ '^/([^/\\].*)?$' AND length("link") <= 500))
);
CREATE INDEX "notifications_inbox_idx"
  ON "notifications" ("organization_id", "recipient_user_id", "created_at" DESC, "id" DESC);
CREATE INDEX "notifications_unread_idx"
  ON "notifications" ("organization_id", "recipient_user_id") WHERE "read_at" IS NULL;

CREATE TABLE "notification_preferences" (
  "id"              UUID         NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID         NOT NULL,
  "user_id"         UUID         NOT NULL,
  "category"        TEXT         NOT NULL,
  "channel"         TEXT         NOT NULL,
  "enabled"         BOOLEAN      NOT NULL,
  "updated_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "notification_preferences_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "notification_preferences_unique" UNIQUE ("organization_id", "user_id", "category", "channel"),
  CONSTRAINT "notification_preferences_member_fkey" FOREIGN KEY ("organization_id", "user_id")
    REFERENCES "memberships" ("organization_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "notification_preferences_category_shape" CHECK ("category" ~ '^[a-z][a-z0-9_]{0,39}$'),
  CONSTRAINT "notification_preferences_channel" CHECK ("channel" IN ('in_app', 'email'))
);

CREATE TABLE "notification_deliveries" (
  "id"                UUID         NOT NULL DEFAULT gen_random_uuid(),
  "organization_id"   UUID         NOT NULL,
  "recipient_user_id" UUID         NOT NULL,
  "recipient_email"   TEXT         NOT NULL,
  -- NULL when the recipient turned the in-app channel off (the e-mail is still delivered and recorded)
  "notification_id"   UUID,
  "event_type"        TEXT         NOT NULL,
  "dedup_key"         TEXT         NOT NULL,
  "channel"           TEXT         NOT NULL,
  "status"            TEXT         NOT NULL,
  "attempts"          INTEGER      NOT NULL DEFAULT 0,
  "last_error"        TEXT,
  "last_attempt_at"   TIMESTAMPTZ(3),
  "sent_at"           TIMESTAMPTZ(3),
  "message_id"        TEXT,
  "created_at"        TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at"        TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "notification_deliveries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "notification_deliveries_org_id_key" UNIQUE ("organization_id", "id"),
  -- one record per (recipient, event, channel): it is the delivery claim ('pending' while a worker is sending),
  -- which is what keeps two workers from sending the same e-mail, and retries update it
  CONSTRAINT "notification_deliveries_unique" UNIQUE ("organization_id", "recipient_user_id", "dedup_key", "channel"),
  CONSTRAINT "notification_deliveries_notification_fkey" FOREIGN KEY ("organization_id", "notification_id")
    REFERENCES "notifications" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "notification_deliveries_channel" CHECK ("channel" IN ('email')),
  CONSTRAINT "notification_deliveries_status" CHECK ("status" IN ('pending', 'sent', 'failed')),
  CONSTRAINT "notification_deliveries_attempts" CHECK ("attempts" >= 0),
  CONSTRAINT "notification_deliveries_dedup_len" CHECK (length("dedup_key") BETWEEN 1 AND 200),
  CONSTRAINT "notification_deliveries_error_len" CHECK ("last_error" IS NULL OR length("last_error") <= 1000)
);
CREATE INDEX "notification_deliveries_status_idx"
  ON "notification_deliveries" ("organization_id", "status", "updated_at" DESC);

-- ---------------------------------------------------------------------------
-- 2. Row-level security
-- ---------------------------------------------------------------------------
ALTER TABLE "notifications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notifications" FORCE ROW LEVEL SECURITY;
CREATE POLICY recipient_only ON "notifications"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
     AND "recipient_user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
     AND "recipient_user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE "notification_preferences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notification_preferences" FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_only ON "notification_preferences"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
     AND "user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
     AND "user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE "notification_deliveries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notification_deliveries" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "notification_deliveries"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- 3. Grants (explicit: no default grants)
-- ---------------------------------------------------------------------------
REVOKE ALL ON "notifications", "notification_preferences", "notification_deliveries" FROM PUBLIC;
REVOKE ALL ON "notifications", "notification_preferences", "notification_deliveries" FROM plan_app;
REVOKE ALL ON "notifications", "notification_preferences", "notification_deliveries" FROM plan_worker;

-- API: a user reads their inbox and flips read_at (nothing else of a notification is mutable), manages
-- their own preferences, and administrators read delivery records. Notifications are only ever CREATED by
-- the worker (through the outbox), never by an API request.
GRANT SELECT ON "notifications" TO plan_app;
GRANT UPDATE ("read_at") ON "notifications" TO plan_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "notification_preferences" TO plan_app;
GRANT SELECT ON "notification_deliveries" TO plan_app;

-- Worker: creates notifications, reads preferences, records delivery outcomes.
GRANT SELECT, INSERT ON "notifications" TO plan_worker;
GRANT SELECT ON "notification_preferences" TO plan_worker;
GRANT SELECT, INSERT, UPDATE ON "notification_deliveries" TO plan_worker;
