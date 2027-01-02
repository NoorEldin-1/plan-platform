-- Protected MCP actions are approved by the person in Plane, not by the AI app that asks for them. One row = one
-- exact call (who, which tool, which arguments) waiting for its person; an approval lets that call through once.
-- New table only: no existing row or column is touched.
CREATE TABLE "mcp_action_approvals" (
  "id"              uuid           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" uuid           NOT NULL,
  "user_id"         uuid           NOT NULL,
  "tool"            text           NOT NULL,
  "args_hash"       text           NOT NULL,
  "summary"         text           NOT NULL,
  "client_name"     text,
  "status"          text           NOT NULL DEFAULT 'pending',
  "created_at"      timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decided_at"      timestamptz(3),
  "expires_at"      timestamptz(3) NOT NULL,
  CONSTRAINT "mcp_action_approvals_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "mcp_action_approvals_organization_id_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "mcp_action_approvals_user_id_fkey" FOREIGN KEY ("user_id")
    REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "mcp_action_approvals_status_known"
    CHECK ("status" IN ('pending', 'approved', 'rejected', 'used', 'expired')),
  CONSTRAINT "mcp_action_approvals_tool_shape" CHECK ("tool" ~ '^[a-z][a-z0-9_]{0,63}$'),
  CONSTRAINT "mcp_action_approvals_hash_shape" CHECK ("args_hash" ~ '^[A-Za-z0-9_-]{43}$'),
  CONSTRAINT "mcp_action_approvals_summary_length" CHECK (length("summary") <= 1000),
  CONSTRAINT "mcp_action_approvals_client_length" CHECK (length("client_name") <= 60)
);

CREATE UNIQUE INDEX "mcp_action_approvals_organization_id_id_key" ON "mcp_action_approvals"("organization_id", "id");
-- One open request per exact call: asking again does not make a second one.
CREATE UNIQUE INDEX "mcp_action_approvals_open_key"
  ON "mcp_action_approvals"("organization_id", "user_id", "tool", "args_hash")
  WHERE "status" IN ('pending', 'approved');
CREATE INDEX "mcp_action_approvals_owner_idx"
  ON "mcp_action_approvals"("organization_id", "user_id", "created_at" DESC);

-- Private to the person: an administrator neither sees nor decides somebody else's.
ALTER TABLE "mcp_action_approvals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "mcp_action_approvals" FORCE ROW LEVEL SECURITY;
CREATE POLICY own_approvals ON "mcp_action_approvals"
  AS PERMISSIVE FOR ALL
  USING (
    "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND "user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid
  )
  WITH CHECK (
    "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND "user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid
  );

-- DELETE: the person's own finished rows are removed after 30 days (the audit log keeps who decided what).
REVOKE ALL ON "mcp_action_approvals" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON "mcp_action_approvals" TO plan_app;
