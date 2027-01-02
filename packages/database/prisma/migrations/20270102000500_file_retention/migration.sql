-- Files that nobody can open any more leave the object store: deleted files after a grace period, uploads that were
-- never finished, and report exports past their expiry. The rows stay (audit trail, version numbers, foreign keys)
-- and say when their object went.
ALTER TABLE "files"
  ADD COLUMN "purged_at" TIMESTAMPTZ(3),
  ADD CONSTRAINT "files_purged_only_when_gone" CHECK ("purged_at" IS NULL OR "deleted_at" IS NOT NULL OR "status" = 'rejected');
ALTER TABLE "export_jobs"
  ADD COLUMN "purged_at" TIMESTAMPTZ(3);

-- A completed export has its key until its file is purged, and never both.
ALTER TABLE "export_jobs" DROP CONSTRAINT "export_jobs_completed_shape";
ALTER TABLE "export_jobs"
  ADD CONSTRAINT "export_jobs_completed_shape" CHECK ("status" <> 'completed' OR (
    ("storage_key" IS NULL) = ("purged_at" IS NOT NULL)
    AND "size_bytes" IS NOT NULL AND "sha256" IS NOT NULL AND "expires_at" IS NOT NULL AND "completed_at" IS NOT NULL)),
  ADD CONSTRAINT "export_jobs_purged_only_completed" CHECK ("purged_at" IS NULL OR "status" = 'completed');

CREATE INDEX "files_purge_deleted_idx" ON "files" ("deleted_at") WHERE "deleted_at" IS NOT NULL AND "purged_at" IS NULL;
CREATE INDEX "files_purge_pending_idx" ON "files" ("expires_at") WHERE "status" = 'pending';
CREATE INDEX "export_jobs_purge_idx" ON "export_jobs" ("expires_at") WHERE "storage_key" IS NOT NULL;

-- The discovery looks across organizations: only as the owner of its function, only behind its own flag, read only.
CREATE POLICY file_retention_scan ON "files" AS PERMISSIVE FOR SELECT TO plan_migrator
  USING (current_setting('app.file_retention', true) = 'on');
CREATE POLICY file_retention_scan ON "export_jobs" AS PERMISSIVE FOR SELECT TO plan_migrator
  USING (current_setting('app.file_retention', true) = 'on');

-- Organizations with something to purge. Ids only. (One whose files are all under a legal hold is listed again each
-- time; the purge then finds nothing to do.)
CREATE FUNCTION "plan_file_retention_due"(p_now timestamptz, p_days integer, p_limit integer)
  RETURNS TABLE ("organization_id" uuid)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_now IS NULL THEN
    RAISE EXCEPTION 'p_now is required' USING ERRCODE = '22023';
  END IF;
  IF p_days IS NULL OR p_days < 1 OR p_days > 3650 THEN
    RAISE EXCEPTION 'p_days must be between 1 and 3650' USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 500' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.file_retention', 'on', true);
  RETURN QUERY
  SELECT x."org" FROM (
    SELECT f."organization_id" AS "org" FROM public."files" f
     WHERE f."deleted_at" < p_now - make_interval(days => p_days) AND f."purged_at" IS NULL
    UNION
    SELECT f."organization_id" FROM public."files" f
     WHERE f."status" = 'pending' AND f."expires_at" < p_now - interval '24 hours'
    UNION
    SELECT e."organization_id" FROM public."export_jobs" e
     WHERE e."storage_key" IS NOT NULL AND e."status" = 'completed' AND e."expires_at" < p_now) x
   ORDER BY x."org"
   LIMIT p_limit;
  PERFORM set_config('app.file_retention', 'off', true);
END
$$;
REVOKE ALL ON FUNCTION "plan_file_retention_due"(timestamptz, integer, integer) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_file_retention_due"(timestamptz, integer, integer) TO plan_worker;

-- Marks up to p_limit objects of each kind as purged, for the organization of the tenant context, and gives back what
-- they were. The caller deletes the objects BEFORE it commits: when that fails, the marks are rolled back with it and
-- the next scan tries again. Kept: whatever a legal hold on its project or its uploader covers, and files the media
-- library still uses (a scheduled post is built from them). `unresolved`: a deleted file whose project cannot be told, so no hold can
-- be checked; it is kept and reported.
CREATE FUNCTION "plan_file_retention_mark"(p_org uuid, p_now timestamptz, p_days integer, p_limit integer)
  RETURNS TABLE ("kind" text, "id" uuid)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  r record;
BEGIN
  IF p_org IS NULL OR p_org IS DISTINCT FROM NULLIF(current_setting('app.org_id', true), '')::uuid THEN
    RAISE EXCEPTION 'organization does not match the tenant context' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL THEN
    RAISE EXCEPTION 'p_now is required' USING ERRCODE = '22023';
  END IF;
  IF p_days IS NULL OR p_days < 1 OR p_days > 3650 THEN
    RAISE EXCEPTION 'p_days must be between 1 and 3650' USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 500' USING ERRCODE = '22023';
  END IF;

  -- 1. deleted files. The project of a file is found the way the API finds it when somebody deletes one.
  FOR r IN
    SELECT f."id", f."resource_type", f."resource_id", f."size_bytes",
           CASE f."resource_type"
             WHEN 'deliverable' THEN (SELECT d."project_id" FROM public."deliverables" d
                                       WHERE d."organization_id" = p_org AND d."id" = f."resource_id")
             ELSE f."resource_id"
           END AS "project_id"
      FROM public."files" f
      JOIN public."memberships" m ON m."organization_id" = p_org AND m."id" = f."uploaded_by_membership_id"
     WHERE f."organization_id" = p_org AND f."purged_at" IS NULL
       AND f."deleted_at" < p_now - make_interval(days => p_days)
       AND f."resource_type" IN ('project', 'project_studio', 'deliverable')
       AND NOT EXISTS (SELECT 1 FROM public."media_asset_versions" v
                        WHERE v."organization_id" = p_org AND v."file_id" = f."id")
       AND NOT EXISTS (
         SELECT 1 FROM public."legal_holds" h
          WHERE h."organization_id" = p_org AND h."status" = 'active'
            AND ((h."scope" = 'user' AND h."user_id" = m."user_id")
              OR (h."scope" = 'project' AND h."project_id" = CASE f."resource_type"
                    WHEN 'deliverable' THEN (SELECT d."project_id" FROM public."deliverables" d
                                              WHERE d."organization_id" = p_org AND d."id" = f."resource_id")
                    ELSE f."resource_id" END)))
     ORDER BY f."deleted_at"
     LIMIT p_limit
     FOR UPDATE OF f SKIP LOCKED
  LOOP
    IF r."project_id" IS NULL THEN
      "kind" := 'unresolved'; "id" := r."id"; RETURN NEXT;
      CONTINUE;
    END IF;
    UPDATE public."files" f SET "purged_at" = p_now, "updated_at" = p_now
     WHERE f."organization_id" = p_org AND f."id" = r."id";
    INSERT INTO public."audit_logs" ("organization_id", "operation", "resource_type", "resource_id", "summary", "outcome")
    VALUES (p_org, 'file.purge', 'file', r."id",
            jsonb_build_object('target', jsonb_build_object('type', r."resource_type", 'id', r."resource_id"),
                               'projectId', r."project_id", 'sizeBytes', r."size_bytes", 'afterDays', p_days),
            'success');
    "kind" := 'file'; "id" := r."id"; RETURN NEXT;
  END LOOP;

  -- deleted files of a kind this function does not know
  RETURN QUERY
  SELECT 'unresolved'::text, f."id" FROM public."files" f
   WHERE f."organization_id" = p_org AND f."purged_at" IS NULL
     AND f."deleted_at" < p_now - make_interval(days => p_days)
     AND f."resource_type" NOT IN ('project', 'project_studio', 'deliverable')
   LIMIT p_limit;

  -- 2. uploads that were started and never finished
  RETURN QUERY
  UPDATE public."files" f
     SET "status" = 'rejected', "reject_reason" = 'upload_expired', "purged_at" = p_now, "updated_at" = p_now
   WHERE f."organization_id" = p_org AND f."id" IN (
     SELECT p."id" FROM public."files" p
      WHERE p."organization_id" = p_org AND p."status" = 'pending' AND p."expires_at" < p_now - interval '24 hours'
      ORDER BY p."expires_at"
      LIMIT p_limit
      FOR UPDATE SKIP LOCKED)
  RETURNING 'upload'::text, f."id";

  -- 3. report exports past their expiry
  RETURN QUERY
  UPDATE public."export_jobs" e
     SET "storage_key" = NULL, "purged_at" = p_now, "updated_at" = p_now
   WHERE e."organization_id" = p_org AND e."id" IN (
     SELECT x."id" FROM public."export_jobs" x
      WHERE x."organization_id" = p_org AND x."storage_key" IS NOT NULL AND x."status" = 'completed'
        AND x."expires_at" < p_now
      ORDER BY x."expires_at"
      LIMIT p_limit
      FOR UPDATE SKIP LOCKED)
  RETURNING 'export'::text, e."id";
END
$$;
REVOKE ALL ON FUNCTION "plan_file_retention_mark"(uuid, timestamptz, integer, integer) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_file_retention_mark"(uuid, timestamptz, integer, integer) TO plan_worker;
