-- Built-in chat: channels, their members, messages, edit history and mentions.
--
-- Isolation: every table carries organization_id (FORCE RLS). A private channel, a direct message and a group are
-- readable by their members only: the channel policy checks app.user_id, and message content is visible only through a
-- visible channel, so even an organization owner (or a bug in the API) reads nothing of a conversation they are not in.
-- Project channels are open at this level inside the organization; the API applies the live project access rule.
--
-- Speed: `seq` gives each channel a total order (taken from the channel row under its lock). Unread needs no count over
-- messages: a channel counts its top-level messages (root_count), a member stores how many of them are read.
-- New tables only: no existing row or column is touched.

CREATE TABLE "chat_channels" (
  "id"                 UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id"    UUID           NOT NULL,
  "kind"               TEXT           NOT NULL,
  "visibility"         TEXT           NOT NULL,
  "name"               TEXT,
  "topic"              TEXT,
  "project_id"         UUID,
  -- sorted participant ids of a dm/group: opening the same conversation twice finds the same row
  "dm_key"             TEXT,
  "last_seq"           INTEGER        NOT NULL DEFAULT 0,
  "root_count"         INTEGER        NOT NULL DEFAULT 0,
  -- grows with every send, edit and delete: "what changed since N" is exact, without clocks
  "last_change"        INTEGER        NOT NULL DEFAULT 0,
  "last_message_at"    TIMESTAMPTZ(3),
  "created_by_user_id" UUID           NOT NULL,
  "archived_at"        TIMESTAMPTZ(3),
  "version"            INTEGER        NOT NULL DEFAULT 1,
  "created_at"         TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "chat_channels_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "chat_channels_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "chat_channels_project_key" UNIQUE ("organization_id", "project_id"),
  CONSTRAINT "chat_channels_dm_key" UNIQUE ("organization_id", "dm_key"),
  CONSTRAINT "chat_channels_org_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "chat_channels_project_fkey" FOREIGN KEY ("organization_id", "project_id")
    REFERENCES "projects" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "chat_channels_creator_fkey" FOREIGN KEY ("organization_id", "created_by_user_id")
    REFERENCES "memberships" ("organization_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "chat_channels_kind_known" CHECK ("kind" IN ('org', 'project', 'channel', 'dm', 'group')),
  CONSTRAINT "chat_channels_visibility_known" CHECK ("visibility" IN ('public', 'private')),
  CONSTRAINT "chat_channels_shape" CHECK (
    ("kind" = 'project') = ("project_id" IS NOT NULL)
    AND ("kind" IN ('dm', 'group')) = ("dm_key" IS NOT NULL)
    AND ("kind" = 'channel') = ("name" IS NOT NULL)
    AND ("kind" <> 'org' OR "visibility" = 'public')
    AND ("kind" NOT IN ('project', 'dm', 'group') OR "visibility" = 'private')
  ),
  CONSTRAINT "chat_channels_name_len" CHECK ("name" IS NULL OR length("name") BETWEEN 1 AND 80),
  CONSTRAINT "chat_channels_topic_len" CHECK ("topic" IS NULL OR length("topic") <= 250),
  CONSTRAINT "chat_channels_counters" CHECK ("root_count" >= 0 AND "last_seq" >= "root_count" AND "last_change" >= "last_seq")
);
-- one general channel per organization
CREATE UNIQUE INDEX "chat_channels_one_org" ON "chat_channels" ("organization_id") WHERE "kind" = 'org';
-- names of open channels are unique, ignoring case
CREATE UNIQUE INDEX "chat_channels_public_name" ON "chat_channels" ("organization_id", lower("name"))
  WHERE "kind" = 'channel' AND "visibility" = 'public' AND "archived_at" IS NULL;

CREATE TABLE "chat_channel_members" (
  "id"              UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID           NOT NULL,
  "channel_id"      UUID           NOT NULL,
  "user_id"         UUID           NOT NULL,
  "role"            TEXT           NOT NULL DEFAULT 'member',
  -- false: only the reading position is kept (org and project channels, or somebody who left)
  "joined"          BOOLEAN        NOT NULL DEFAULT true,
  "last_read_seq"   INTEGER        NOT NULL DEFAULT 0,
  "read_root_no"    INTEGER        NOT NULL DEFAULT 0,
  "created_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "chat_channel_members_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "chat_channel_members_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "chat_channel_members_unique" UNIQUE ("organization_id", "channel_id", "user_id"),
  CONSTRAINT "chat_channel_members_channel_fkey" FOREIGN KEY ("organization_id", "channel_id")
    REFERENCES "chat_channels" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "chat_channel_members_user_fkey" FOREIGN KEY ("organization_id", "user_id")
    REFERENCES "memberships" ("organization_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "chat_channel_members_role_known" CHECK ("role" IN ('admin', 'member')),
  CONSTRAINT "chat_channel_members_position" CHECK ("read_root_no" >= 0 AND "last_read_seq" >= "read_root_no")
);
CREATE INDEX "chat_channel_members_user_idx" ON "chat_channel_members" ("organization_id", "user_id", "channel_id");

CREATE TABLE "chat_messages" (
  "id"                 UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id"    UUID           NOT NULL,
  "channel_id"         UUID           NOT NULL,
  "seq"                INTEGER        NOT NULL,
  -- how many top-level messages the channel held up to and including this one
  "root_no"            INTEGER        NOT NULL,
  "parent_id"          UUID,
  "author_user_id"     UUID           NOT NULL,
  -- made by the sender's device: sending again after a lost answer finds the first message
  "client_id"          UUID           NOT NULL,
  "body"               JSONB          NOT NULL,
  "body_text"          TEXT           NOT NULL,
  "version"            INTEGER        NOT NULL DEFAULT 1,
  -- the channel's last_change when this row was last sent, edited or deleted (catch-up after being offline)
  "change_no"          INTEGER        NOT NULL,
  "edited_at"          TIMESTAMPTZ(3),
  "deleted_at"         TIMESTAMPTZ(3),
  "deleted_by_user_id" UUID,
  "created_at"         TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "chat_messages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "chat_messages_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "chat_messages_seq_key" UNIQUE ("organization_id", "channel_id", "seq"),
  CONSTRAINT "chat_messages_client_key" UNIQUE ("organization_id", "channel_id", "author_user_id", "client_id"),
  CONSTRAINT "chat_messages_channel_fkey" FOREIGN KEY ("organization_id", "channel_id")
    REFERENCES "chat_channels" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "chat_messages_parent_fkey" FOREIGN KEY ("organization_id", "parent_id")
    REFERENCES "chat_messages" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "chat_messages_author_fkey" FOREIGN KEY ("organization_id", "author_user_id")
    REFERENCES "memberships" ("organization_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "chat_messages_body_shape" CHECK (jsonb_typeof("body") = 'object' AND "body"->>'type' = 'doc'),
  CONSTRAINT "chat_messages_text_len" CHECK (length("body_text") <= 10000),
  CONSTRAINT "chat_messages_numbers" CHECK ("seq" >= 1 AND "root_no" >= 0 AND "version" >= 1),
  CONSTRAINT "chat_messages_not_own_parent" CHECK ("parent_id" IS NULL OR "parent_id" <> "id")
);
-- a page of the conversation: top-level messages only, newest first
CREATE INDEX "chat_messages_roots_idx" ON "chat_messages" ("organization_id", "channel_id", "seq" DESC)
  WHERE "parent_id" IS NULL;
CREATE INDEX "chat_messages_thread_idx" ON "chat_messages" ("organization_id", "parent_id", "seq")
  WHERE "parent_id" IS NOT NULL;
CREATE INDEX "chat_messages_changed_idx" ON "chat_messages" ("organization_id", "channel_id", "change_no");

CREATE TABLE "chat_message_revisions" (
  "id"                UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id"   UUID           NOT NULL,
  "message_id"        UUID           NOT NULL,
  "revision"          INTEGER        NOT NULL,
  -- the body as it was BEFORE the edit/delete that created this revision
  "body"              JSONB          NOT NULL,
  "edited_by_user_id" UUID           NOT NULL,
  "created_at"        TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "chat_message_revisions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "chat_message_revisions_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "chat_message_revisions_unique" UNIQUE ("organization_id", "message_id", "revision"),
  CONSTRAINT "chat_message_revisions_message_fkey" FOREIGN KEY ("organization_id", "message_id")
    REFERENCES "chat_messages" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "chat_message_revisions_editor_fkey" FOREIGN KEY ("organization_id", "edited_by_user_id")
    REFERENCES "memberships" ("organization_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- Who was mentioned (and could read the channel). seq is copied so "unread mentions" is one index range.
CREATE TABLE "chat_mentions" (
  "id"                UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id"   UUID           NOT NULL,
  "channel_id"        UUID           NOT NULL,
  "message_id"        UUID           NOT NULL,
  "mentioned_user_id" UUID           NOT NULL,
  "seq"               INTEGER        NOT NULL,
  "created_at"        TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "chat_mentions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "chat_mentions_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "chat_mentions_unique" UNIQUE ("organization_id", "message_id", "mentioned_user_id"),
  CONSTRAINT "chat_mentions_channel_fkey" FOREIGN KEY ("organization_id", "channel_id")
    REFERENCES "chat_channels" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "chat_mentions_message_fkey" FOREIGN KEY ("organization_id", "message_id")
    REFERENCES "chat_messages" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "chat_mentions_user_fkey" FOREIGN KEY ("organization_id", "mentioned_user_id")
    REFERENCES "memberships" ("organization_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "chat_mentions_unread_idx"
  ON "chat_mentions" ("organization_id", "mentioned_user_id", "channel_id", "seq");

-- Row-level security ----------------------------------------------------------------
ALTER TABLE "chat_channels" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "chat_channels" FORCE ROW LEVEL SECURITY;
ALTER TABLE "chat_channel_members" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "chat_channel_members" FORCE ROW LEVEL SECURITY;
ALTER TABLE "chat_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "chat_messages" FORCE ROW LEVEL SECURITY;
ALTER TABLE "chat_message_revisions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "chat_message_revisions" FORCE ROW LEVEL SECURITY;
ALTER TABLE "chat_mentions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "chat_mentions" FORCE ROW LEVEL SECURITY;

-- Membership rows hold no content; they are readable inside the organization so the channel policy can use them.
CREATE POLICY tenant_isolation ON "chat_channel_members" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

CREATE POLICY members_only ON "chat_channels" AS PERMISSIVE FOR ALL
  USING (
    "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND (
      "visibility" = 'public'
      OR "kind" = 'project'
      -- the creator's own INSERT ... RETURNING, before the member rows exist
      OR ("last_seq" = 0 AND "created_by_user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid)
      OR EXISTS (
        SELECT 1 FROM "chat_channel_members" m
         WHERE m."organization_id" = "chat_channels"."organization_id"
           AND m."channel_id" = "chat_channels"."id"
           AND m."user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid
           AND m."joined"
      )
    )
  )
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

CREATE POLICY channel_readers ON "chat_messages" AS PERMISSIVE FOR ALL
  USING (
    "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND EXISTS (SELECT 1 FROM "chat_channels" c
                 WHERE c."organization_id" = "chat_messages"."organization_id" AND c."id" = "chat_messages"."channel_id")
  )
  WITH CHECK (
    "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND EXISTS (SELECT 1 FROM "chat_channels" c
                 WHERE c."organization_id" = "chat_messages"."organization_id" AND c."id" = "chat_messages"."channel_id")
  );

CREATE POLICY channel_readers ON "chat_mentions" AS PERMISSIVE FOR ALL
  USING (
    "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND EXISTS (SELECT 1 FROM "chat_channels" c
                 WHERE c."organization_id" = "chat_mentions"."organization_id" AND c."id" = "chat_mentions"."channel_id")
  )
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

CREATE POLICY channel_readers ON "chat_message_revisions" AS PERMISSIVE FOR ALL
  USING (
    "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND EXISTS (SELECT 1 FROM "chat_messages" m
                 WHERE m."organization_id" = "chat_message_revisions"."organization_id"
                   AND m."id" = "chat_message_revisions"."message_id")
  )
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Grants (explicit: no default grants) ------------------------------------------------
REVOKE ALL ON "chat_channels", "chat_channel_members", "chat_messages", "chat_message_revisions", "chat_mentions"
  FROM PUBLIC, plan_app, plan_worker;

GRANT SELECT, INSERT ON "chat_channels" TO plan_app;
GRANT UPDATE ("name", "topic", "last_seq", "root_count", "last_change", "last_message_at", "archived_at", "version")
  ON "chat_channels" TO plan_app;
GRANT SELECT, INSERT ON "chat_channel_members" TO plan_app;
GRANT UPDATE ("role", "joined", "last_read_seq", "read_root_no") ON "chat_channel_members" TO plan_app;
-- Messages are never hard-deleted by the API; author, channel and order can never change.
GRANT SELECT, INSERT ON "chat_messages" TO plan_app;
GRANT UPDATE ("body", "body_text", "version", "change_no", "edited_at", "deleted_at", "deleted_by_user_id")
  ON "chat_messages" TO plan_app;
-- History and mentions are append-only.
GRANT SELECT, INSERT ON "chat_message_revisions" TO plan_app;
GRANT SELECT, INSERT ON "chat_mentions" TO plan_app;
