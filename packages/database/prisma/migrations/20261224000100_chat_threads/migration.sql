-- Built-in chat, second part: reactions, attachments, pins, muting and search. Only adds; no existing row changes
-- meaning (the generated column is filled by the statement that adds it).

ALTER TABLE "chat_channel_members" ADD COLUMN "muted" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "chat_messages"
  ADD COLUMN "pinned_at" TIMESTAMPTZ(3),
  ADD COLUMN "pinned_by_user_id" UUID,
  -- '/', '.', '@', ':', '-' and '_' become spaces, so parts of links, addresses and versions are found as words
  ADD COLUMN "search_vector" tsvector GENERATED ALWAYS AS (
    to_tsvector('simple'::regconfig, translate("body_text", '/.@:-_', '      '))
  ) STORED,
  ADD CONSTRAINT "chat_messages_pinner_fkey" FOREIGN KEY ("organization_id", "pinned_by_user_id")
    REFERENCES "memberships" ("organization_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "chat_messages_pin_shape" CHECK (("pinned_at" IS NULL) = ("pinned_by_user_id" IS NULL));
CREATE INDEX "chat_messages_pinned_idx" ON "chat_messages" ("organization_id", "channel_id", "pinned_at")
  WHERE "pinned_at" IS NOT NULL;
-- Search reads newest first and stops when the page is full. (A GIN index would never be used: under row level
-- security PostgreSQL only pushes leakproof operators into an index, and @@ is not one.)
CREATE INDEX "chat_messages_recent_idx" ON "chat_messages" ("organization_id", "created_at" DESC);

CREATE TABLE "chat_reactions" (
  "id"              UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID           NOT NULL,
  "channel_id"      UUID           NOT NULL,
  "message_id"      UUID           NOT NULL,
  "user_id"         UUID           NOT NULL,
  "emoji"           TEXT           NOT NULL,
  "created_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "chat_reactions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "chat_reactions_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "chat_reactions_unique" UNIQUE ("organization_id", "message_id", "user_id", "emoji"),
  CONSTRAINT "chat_reactions_channel_fkey" FOREIGN KEY ("organization_id", "channel_id")
    REFERENCES "chat_channels" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "chat_reactions_message_fkey" FOREIGN KEY ("organization_id", "message_id")
    REFERENCES "chat_messages" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "chat_reactions_user_fkey" FOREIGN KEY ("organization_id", "user_id")
    REFERENCES "memberships" ("organization_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "chat_reactions_emoji_len" CHECK (length("emoji") BETWEEN 1 AND 32)
);

-- The files of a message. The bytes, the malware scan and the download stay with "files".
CREATE TABLE "chat_attachments" (
  "id"              UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID           NOT NULL,
  "channel_id"      UUID           NOT NULL,
  "message_id"      UUID           NOT NULL,
  "file_id"         UUID           NOT NULL,
  "position"        INTEGER        NOT NULL,
  "created_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "chat_attachments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "chat_attachments_org_id_key" UNIQUE ("organization_id", "id"),
  -- a file belongs to one message
  CONSTRAINT "chat_attachments_file_key" UNIQUE ("organization_id", "file_id"),
  CONSTRAINT "chat_attachments_channel_fkey" FOREIGN KEY ("organization_id", "channel_id")
    REFERENCES "chat_channels" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "chat_attachments_message_fkey" FOREIGN KEY ("organization_id", "message_id")
    REFERENCES "chat_messages" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "chat_attachments_file_fkey" FOREIGN KEY ("organization_id", "file_id")
    REFERENCES "files" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "chat_attachments_position" CHECK ("position" BETWEEN 0 AND 9)
);
CREATE INDEX "chat_attachments_message_idx" ON "chat_attachments" ("organization_id", "message_id", "position");
CREATE INDEX "chat_attachments_channel_idx" ON "chat_attachments" ("organization_id", "channel_id", "created_at" DESC);

-- Row-level security: visible exactly where the conversation is ------------------------
ALTER TABLE "chat_reactions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "chat_reactions" FORCE ROW LEVEL SECURITY;
ALTER TABLE "chat_attachments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "chat_attachments" FORCE ROW LEVEL SECURITY;

CREATE POLICY channel_readers ON "chat_reactions" AS PERMISSIVE FOR ALL
  USING (
    "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND EXISTS (SELECT 1 FROM "chat_channels" c
                 WHERE c."organization_id" = "chat_reactions"."organization_id" AND c."id" = "chat_reactions"."channel_id")
  )
  WITH CHECK (
    "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND EXISTS (SELECT 1 FROM "chat_channels" c
                 WHERE c."organization_id" = "chat_reactions"."organization_id" AND c."id" = "chat_reactions"."channel_id")
  );

CREATE POLICY channel_readers ON "chat_attachments" AS PERMISSIVE FOR ALL
  USING (
    "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND EXISTS (SELECT 1 FROM "chat_channels" c
                 WHERE c."organization_id" = "chat_attachments"."organization_id" AND c."id" = "chat_attachments"."channel_id")
  )
  WITH CHECK (
    "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND EXISTS (SELECT 1 FROM "chat_channels" c
                 WHERE c."organization_id" = "chat_attachments"."organization_id" AND c."id" = "chat_attachments"."channel_id")
  );

-- Grants (explicit: no default grants) ------------------------------------------------
REVOKE ALL ON "chat_reactions", "chat_attachments" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, DELETE ON "chat_reactions" TO plan_app;
GRANT SELECT, INSERT ON "chat_attachments" TO plan_app;
GRANT UPDATE ("muted") ON "chat_channel_members" TO plan_app;
GRANT UPDATE ("pinned_at", "pinned_by_user_id") ON "chat_messages" TO plan_app;
