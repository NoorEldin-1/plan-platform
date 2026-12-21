-- MCP server: personal access tokens for MCP clients without OAuth. One token = one user in one organization,
-- stored as a sha-256 hash (the raw `plan_pat_...` value is shown once). Expand-only: a new table.
CREATE TABLE "mcp_tokens" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "name" text NOT NULL,
  "token_prefix" text NOT NULL,
  "token_hash" text NOT NULL,
  "scopes" text[] NOT NULL,
  "expires_at" timestamptz(3) NOT NULL,
  "last_used_at" timestamptz(3),
  "revoked_at" timestamptz(3),
  "created_at" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "mcp_tokens_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "mcp_tokens_organization_id_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "mcp_tokens_user_id_fkey" FOREIGN KEY ("user_id")
    REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "mcp_tokens_token_hash_shape" CHECK ("token_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "mcp_tokens_prefix_shape" CHECK ("token_prefix" ~ '^plan_pat_[0-9A-Za-z]{3}$'),
  CONSTRAINT "mcp_tokens_name_length" CHECK (length(btrim("name")) BETWEEN 1 AND 80),
  CONSTRAINT "mcp_tokens_scopes" CHECK (
    cardinality("scopes") BETWEEN 1 AND 2 AND "scopes" <@ ARRAY['read', 'write']::text[]
  ),
  CONSTRAINT "mcp_tokens_expiry_after_creation" CHECK ("expires_at" > "created_at")
);

CREATE UNIQUE INDEX "mcp_tokens_organization_id_id_key" ON "mcp_tokens"("organization_id", "id");
CREATE UNIQUE INDEX "mcp_tokens_token_hash_key" ON "mcp_tokens"("token_hash");
CREATE INDEX "mcp_tokens_organization_id_user_id_idx" ON "mcp_tokens"("organization_id", "user_id");

-- Row-level security: a user sees and changes only their OWN tokens in the organization the transaction acts in.
-- Verifying a presented token happens before the user is known: `token_lookup` lets the transaction read exactly
-- the row whose hash it presents, inside the organization of the MCP URL. Read-only.
ALTER TABLE "mcp_tokens" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "mcp_tokens" FORCE ROW LEVEL SECURITY;

CREATE POLICY own_tokens ON "mcp_tokens"
  AS PERMISSIVE FOR ALL
  USING (
    "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND "user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid
  )
  WITH CHECK (
    "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND "user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid
  );

CREATE POLICY token_lookup ON "mcp_tokens"
  AS PERMISSIVE FOR SELECT
  USING (
    "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND "token_hash" = NULLIF(current_setting('app.mcp_token_hash', true), '')
  );

-- No DELETE: revocation is an update (revoked_at), the row stays as evidence.
REVOKE ALL ON "mcp_tokens" FROM plan_app;
GRANT SELECT, INSERT, UPDATE ON "mcp_tokens" TO plan_app;
