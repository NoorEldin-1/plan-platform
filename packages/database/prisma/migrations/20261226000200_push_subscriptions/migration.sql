-- Web push: the browsers a person turned notifications on in. One row per browser and organization; the address is
-- given by the browser and only the push services of the browser vendors are accepted (checked by the API and again
-- by the worker before it sends).

CREATE TABLE "push_subscriptions" (
  "id"              UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID           NOT NULL,
  "user_id"         UUID           NOT NULL,
  "endpoint"        TEXT           NOT NULL,
  "p256dh"          TEXT           NOT NULL,
  "auth"            TEXT           NOT NULL,
  "created_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "push_subscriptions_organization_id_id_key" UNIQUE ("organization_id", "id"),
  -- one browser belongs to one person at a time
  CONSTRAINT "push_subscriptions_endpoint_key" UNIQUE ("organization_id", "endpoint"),
  CONSTRAINT "push_subscriptions_user_fkey" FOREIGN KEY ("organization_id", "user_id")
    REFERENCES "memberships" ("organization_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "push_subscriptions_endpoint_size" CHECK (length("endpoint") BETWEEN 10 AND 1000),
  CONSTRAINT "push_subscriptions_keys_size" CHECK (length("p256dh") <= 100 AND length("auth") <= 40)
);
CREATE INDEX "push_subscriptions_user_idx" ON "push_subscriptions" ("organization_id", "user_id");

-- Readable inside the organization: whoever writes a message needs to know whether anybody has to be told.
ALTER TABLE "push_subscriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "push_subscriptions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "push_subscriptions" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Grants (explicit: no default grants) ------------------------------------------------
REVOKE ALL ON "push_subscriptions" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, DELETE ON "push_subscriptions" TO plan_app;
GRANT SELECT, DELETE ON "push_subscriptions" TO plan_worker;
-- Somebody who read the message meanwhile is not told about it.
GRANT SELECT ("last_read_seq") ON "chat_channel_members" TO plan_worker;
