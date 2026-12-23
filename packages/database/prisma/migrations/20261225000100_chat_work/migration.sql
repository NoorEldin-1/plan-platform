-- Built-in chat, third part: work. A message can lead to tasks, and the channel of a project tells what happened in it.
-- Only adds; no existing row changes meaning.
ALTER TABLE "chat_channels" ADD COLUMN "project_updates" BOOLEAN NOT NULL DEFAULT true;

-- Set on a message the system wrote about the project. Its author is the person who did it, its client_id is the id of
-- the event, so the same event can never be posted twice.
ALTER TABLE "chat_messages"
  ADD COLUMN "update_info" JSONB,
  ADD CONSTRAINT "chat_messages_update_shape" CHECK (
    "update_info" IS NULL
    OR (jsonb_typeof("update_info") = 'object' AND "update_info"->>'type' IS NOT NULL AND "parent_id" IS NULL)
  );

CREATE TABLE "chat_task_links" (
  "id"                 UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id"    UUID           NOT NULL,
  "channel_id"         UUID           NOT NULL,
  "message_id"         UUID           NOT NULL,
  "task_id"            UUID           NOT NULL,
  "created_by_user_id" UUID           NOT NULL,
  "created_at"         TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "chat_task_links_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "chat_task_links_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "chat_task_links_unique" UNIQUE ("organization_id", "message_id", "task_id"),
  CONSTRAINT "chat_task_links_channel_fkey" FOREIGN KEY ("organization_id", "channel_id")
    REFERENCES "chat_channels" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "chat_task_links_message_fkey" FOREIGN KEY ("organization_id", "message_id")
    REFERENCES "chat_messages" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "chat_task_links_task_fkey" FOREIGN KEY ("organization_id", "task_id")
    REFERENCES "tasks" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "chat_task_links_creator_fkey" FOREIGN KEY ("organization_id", "created_by_user_id")
    REFERENCES "memberships" ("organization_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "chat_task_links_task_idx" ON "chat_task_links" ("organization_id", "task_id");

-- Row-level security: visible exactly where the conversation is ------------------------
ALTER TABLE "chat_task_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "chat_task_links" FORCE ROW LEVEL SECURITY;
CREATE POLICY channel_readers ON "chat_task_links" AS PERMISSIVE FOR ALL
  USING (
    "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND EXISTS (SELECT 1 FROM "chat_channels" c
                 WHERE c."organization_id" = "chat_task_links"."organization_id" AND c."id" = "chat_task_links"."channel_id")
  )
  WITH CHECK (
    "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND EXISTS (SELECT 1 FROM "chat_channels" c
                 WHERE c."organization_id" = "chat_task_links"."organization_id" AND c."id" = "chat_task_links"."channel_id")
  );

-- Grants (explicit: no default grants) ------------------------------------------------
REVOKE ALL ON "chat_task_links" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT ON "chat_task_links" TO plan_app;
GRANT UPDATE ("project_updates") ON "chat_channels" TO plan_app;

-- The worker posts project updates. It has no user, so row level security shows it open and project channels only.
GRANT SELECT ("id", "organization_id", "kind", "visibility", "project_id", "project_updates", "archived_at",
              "created_by_user_id", "last_seq", "root_count", "last_change") ON "chat_channels" TO plan_worker;
GRANT UPDATE ("last_seq", "last_change") ON "chat_channels" TO plan_worker;
-- read by the policy of chat_channels
GRANT SELECT ("organization_id", "channel_id", "user_id", "joined") ON "chat_channel_members" TO plan_worker;
GRANT SELECT ("id", "organization_id", "channel_id", "author_user_id", "client_id", "seq", "root_no", "change_no",
              "created_at") ON "chat_messages" TO plan_worker;
GRANT INSERT ("id", "organization_id", "channel_id", "seq", "root_no", "change_no", "author_user_id", "client_id",
              "body", "body_text", "update_info") ON "chat_messages" TO plan_worker;
GRANT SELECT ("status") ON "projects" TO plan_worker;
