-- AI apps connected over OAuth: one row per sign-in (session of the identity provider), person and organization, so a
-- person sees them and can cut one. Administrators can list and cut the access of a member they may suspend.
-- Adds one table, one nullable column and two functions; no existing row is changed.

CREATE TABLE "mcp_connections" (
  "id"              uuid           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" uuid           NOT NULL,
  "user_id"         uuid           NOT NULL,
  "session_id"      text           NOT NULL,
  "client_name"     text,
  "first_used_at"   timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_used_at"    timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revoked_at"      timestamptz(3),
  CONSTRAINT "mcp_connections_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "mcp_connections_organization_id_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "mcp_connections_user_id_fkey" FOREIGN KEY ("user_id")
    REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "mcp_connections_session_length" CHECK (length("session_id") BETWEEN 1 AND 128),
  CONSTRAINT "mcp_connections_client_length" CHECK (length("client_name") <= 60)
);

CREATE UNIQUE INDEX "mcp_connections_organization_id_id_key" ON "mcp_connections"("organization_id", "id");
CREATE UNIQUE INDEX "mcp_connections_organization_id_user_id_session_id_key"
  ON "mcp_connections"("organization_id", "user_id", "session_id");

ALTER TABLE "mcp_connections" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "mcp_connections" FORCE ROW LEVEL SECURITY;
CREATE POLICY own_connections ON "mcp_connections"
  AS PERMISSIVE FOR ALL
  USING (
    "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND "user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid
  )
  WITH CHECK (
    "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND "user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid
  );

-- No DELETE: a cut connection must stay cut for as long as its session could still be refreshed.
REVOKE ALL ON "mcp_connections" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE ON "mcp_connections" TO plan_app;

-- Set while the person's login is disabled at the identity provider (infrastructure/ops/sync-disabled-logins.sh):
-- personal access tokens do not pass the identity provider, so they need to be told.
ALTER TABLE "users" ADD COLUMN "disabled_at" timestamptz(3);

-- The rows above are private to their person. The two functions below are the only way to somebody else's, always
-- inside the acting organization: their owner sees the rows only while the function has raised its
-- transaction-local flag. Who may call them about whom is checked by the API (permission member.suspend).
CREATE POLICY mcp_admin_read ON "mcp_tokens" AS PERMISSIVE FOR SELECT TO plan_migrator
  USING (current_setting('app.mcp_admin', true) = 'on'
    AND "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
CREATE POLICY mcp_admin_revoke ON "mcp_tokens" AS PERMISSIVE FOR UPDATE TO plan_migrator
  USING (current_setting('app.mcp_admin', true) = 'on'
    AND "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (current_setting('app.mcp_admin', true) = 'on'
    AND "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
CREATE POLICY mcp_admin_read ON "mcp_connections" AS PERMISSIVE FOR SELECT TO plan_migrator
  USING (current_setting('app.mcp_admin', true) = 'on'
    AND "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
CREATE POLICY mcp_admin_revoke ON "mcp_connections" AS PERMISSIVE FOR UPDATE TO plan_migrator
  USING (current_setting('app.mcp_admin', true) = 'on'
    AND "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (current_setting('app.mcp_admin', true) = 'on'
    AND "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- What a member's AI apps can still use here: live personal tokens and connections used since `p_since`.
-- Never the hash, the prefix or the session id.
CREATE FUNCTION "plan_mcp_member_access"(p_user uuid, p_now timestamptz, p_since timestamptz)
  RETURNS TABLE ("kind" text, "id" uuid, "name" text, "scopes" text[], "created_at" timestamptz,
                 "last_used_at" timestamptz, "expires_at" timestamptz)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM set_config('app.mcp_admin', 'on', true);
  RETURN QUERY
  SELECT a."kind", a."id", a."name", a."scopes", a."created_at", a."last_used_at", a."expires_at"
    FROM (
      SELECT 'connection'::text AS "kind", c."id", c."client_name" AS "name", ARRAY['read', 'write']::text[] AS "scopes",
             c."first_used_at"::timestamptz AS "created_at", c."last_used_at"::timestamptz AS "last_used_at",
             NULL::timestamptz AS "expires_at"
        FROM public."mcp_connections" c
       WHERE c."user_id" = p_user AND c."revoked_at" IS NULL AND c."last_used_at" > p_since
      UNION ALL
      SELECT 'token'::text, t."id", t."name", t."scopes", t."created_at"::timestamptz,
             t."last_used_at"::timestamptz, t."expires_at"::timestamptz
        FROM public."mcp_tokens" t
       WHERE t."user_id" = p_user AND t."revoked_at" IS NULL AND t."expires_at" > p_now
    ) a
   ORDER BY a."kind", a."created_at" DESC, a."id"
   LIMIT 200;
  PERFORM set_config('app.mcp_admin', 'off', true);
END
$$;
REVOKE ALL ON FUNCTION "plan_mcp_member_access"(uuid, timestamptz, timestamptz) FROM PUBLIC, plan_worker;
GRANT EXECUTE ON FUNCTION "plan_mcp_member_access"(uuid, timestamptz, timestamptz) TO plan_app;

-- Cuts one of them (`p_id`) or, without `p_id`, all of them. Returns what was cut.
CREATE FUNCTION "plan_mcp_revoke_member_access"(p_user uuid, p_id uuid, p_now timestamptz)
  RETURNS TABLE ("kind" text, "id" uuid, "name" text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_user IS NULL OR p_now IS NULL THEN
    RAISE EXCEPTION 'p_user and p_now are required' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.mcp_admin', 'on', true);
  RETURN QUERY
  UPDATE public."mcp_connections" AS c SET "revoked_at" = p_now
   WHERE c."user_id" = p_user AND c."revoked_at" IS NULL AND (p_id IS NULL OR c."id" = p_id)
  RETURNING 'connection'::text, c."id", c."client_name";
  RETURN QUERY
  UPDATE public."mcp_tokens" AS t SET "revoked_at" = p_now
   WHERE t."user_id" = p_user AND t."revoked_at" IS NULL AND (p_id IS NULL OR t."id" = p_id)
  RETURNING 'token'::text, t."id", t."name";
  PERFORM set_config('app.mcp_admin', 'off', true);
END
$$;
REVOKE ALL ON FUNCTION "plan_mcp_revoke_member_access"(uuid, uuid, timestamptz) FROM PUBLIC, plan_worker;
GRANT EXECUTE ON FUNCTION "plan_mcp_revoke_member_access"(uuid, uuid, timestamptz) TO plan_app;
