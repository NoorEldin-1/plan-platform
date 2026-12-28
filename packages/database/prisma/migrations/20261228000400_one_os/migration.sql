-- One OS: the connection of an organization (its key is stored sealed only) and what was last handed over of a post.
CREATE TABLE "one_os_connections" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "key_ciphertext" TEXT NOT NULL,
  "key_hint" TEXT NOT NULL,
  "workspace_id" TEXT NOT NULL,
  "workspace_name" TEXT NOT NULL,
  "connected_by_membership_id" UUID NOT NULL,
  "connected_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- changes are read from here on; the next read is due at next_sync_at
  "changed_since" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "next_sync_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "synced_at" TIMESTAMPTZ(3),
  "problem" TEXT,
  CONSTRAINT "one_os_connections_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "one_os_connections_sealed" CHECK ("key_ciphertext" LIKE 'v1.%')
);
CREATE UNIQUE INDEX "one_os_connections_organization_id_key" ON "one_os_connections"("organization_id");
CREATE UNIQUE INDEX "one_os_connections_organization_id_id_key" ON "one_os_connections"("organization_id", "id");
ALTER TABLE "one_os_connections" ADD CONSTRAINT "one_os_connections_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "one_os_connections" ADD CONSTRAINT "one_os_connections_member_fkey" FOREIGN KEY ("organization_id", "connected_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "content_plan_posts" ADD COLUMN "external_hash" TEXT;

ALTER TABLE "one_os_connections" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "one_os_connections" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "one_os_connections" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
REVOKE ALL ON "one_os_connections" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON "one_os_connections" TO plan_app;

-- Organizations whose next read is due (ids only): a SELECT-only policy for the owner of the function, open only while
-- the function has raised its transaction-local flag.
CREATE POLICY one_os_scan ON "one_os_connections" AS PERMISSIVE FOR SELECT TO plan_migrator
  USING (current_setting('app.one_os_scan', true) = 'on');
CREATE FUNCTION "plan_one_os_due"(p_now timestamptz, p_limit integer)
  RETURNS TABLE ("organization_id" uuid)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_now IS NULL THEN
    RAISE EXCEPTION 'p_now is required' USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 500' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.one_os_scan', 'on', true);
  RETURN QUERY
  SELECT c."organization_id"
    FROM public."one_os_connections" c
   WHERE c."next_sync_at" <= p_now
   ORDER BY c."next_sync_at", c."organization_id"
   LIMIT p_limit;
  PERFORM set_config('app.one_os_scan', 'off', true);
END
$$;
REVOKE ALL ON FUNCTION "plan_one_os_due"(timestamptz, integer) FROM PUBLIC, plan_worker;
GRANT EXECUTE ON FUNCTION "plan_one_os_due"(timestamptz, integer) TO plan_app;
