-- Task 2.7: files, attachments and versioned deliverables.
--
-- Model:
--   files                 one row per uploaded object. It carries its attachment target (resource_type/resource_id:
--                         'project', 'deliverable', later 'task', ...: polymorphic, resolved by registered
--                         authorizers in the API). Lifecycle: pending (upload intent) -> uploaded (size, type and
--                         checksum verified, scan queued) -> clean | quarantined; pending -> rejected (verification
--                         failed). Only `clean` files are usable.
--   deliverable_versions  immutable: one row per completed upload of a deliverable (version_no 1..n).
--
-- Trust boundaries enforced IN THE DATABASE (not only in the API):
--   * only the scan worker (plan_worker) can move a file to clean / quarantined; plan_app cannot, even with a bug;
--   * clean / quarantined are terminal, the status can never go backwards;
--   * the identity columns of a file (name, size, checksum, key, target, owner) never change after the intent;
--   * deliverable versions are append-only (no UPDATE/DELETE for anyone) and may only reference a file that was
--     uploaded for that very deliverable;
--   * nothing here is deleted at runtime (retention is a later task); nobody holds DELETE.
-- Foreign keys are org-aware composites; nothing cascades.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE "files" (
  "id"                         UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id"            UUID           NOT NULL,
  "uploaded_by_membership_id"  UUID           NOT NULL,
  "resource_type"              TEXT           NOT NULL,
  "resource_id"                UUID           NOT NULL,
  "file_name"                  TEXT           NOT NULL,
  "declared_mime"              TEXT           NOT NULL,
  "detected_mime"              TEXT,
  "size_bytes"                 BIGINT         NOT NULL,
  "sha256"                     TEXT           NOT NULL,
  "storage_key"                TEXT           NOT NULL,
  "status"                     TEXT           NOT NULL DEFAULT 'pending',
  "scan_signature"             TEXT,
  "scanned_at"                 TIMESTAMPTZ(3),
  "expires_at"                 TIMESTAMPTZ(3) NOT NULL,
  "completed_at"               TIMESTAMPTZ(3),
  "reject_reason"              TEXT,
  "created_at"                 TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at"                 TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "files_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "files_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "files_storage_key_key" UNIQUE ("storage_key"),
  CONSTRAINT "files_uploader_fkey" FOREIGN KEY ("organization_id", "uploaded_by_membership_id")
    REFERENCES "memberships" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "files_org_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "files_resource_type_shape" CHECK ("resource_type" ~ '^[a-z][a-z_]{0,39}$'),
  CONSTRAINT "files_name_shape" CHECK (length("file_name") BETWEEN 1 AND 200 AND "file_name" !~ '[[:cntrl:]/\\]'),
  CONSTRAINT "files_mime_shape" CHECK ("declared_mime" ~ '^[a-z0-9][a-z0-9.+-]*/[a-z0-9][a-z0-9.+-]*$' AND length("declared_mime") <= 100),
  CONSTRAINT "files_size_positive" CHECK ("size_bytes" > 0),
  CONSTRAINT "files_sha256_shape" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "files_storage_key_shape" CHECK ("storage_key" ~ '^[A-Za-z0-9/_-]{1,255}$' AND "storage_key" !~ '\.\.'),
  CONSTRAINT "files_status" CHECK ("status" IN ('pending', 'uploaded', 'clean', 'quarantined', 'rejected')),
  CONSTRAINT "files_reject_reason" CHECK (("status" = 'rejected') = ("reject_reason" IS NOT NULL) AND length(coalesce("reject_reason", '')) <= 200),
  -- a file that left 'pending' was verified: its detected type and completion time are recorded
  CONSTRAINT "files_verified_when_uploaded" CHECK ("status" IN ('pending', 'rejected') OR ("detected_mime" IS NOT NULL AND "completed_at" IS NOT NULL)),
  CONSTRAINT "files_scanned_when_final" CHECK (
    ("status" IN ('clean', 'quarantined')) = ("scanned_at" IS NOT NULL)
    AND ("status" <> 'quarantined' OR "scan_signature" IS NOT NULL)
  )
);
CREATE INDEX "files_resource_idx" ON "files" ("organization_id", "resource_type", "resource_id", "created_at" DESC);
CREATE INDEX "files_uploader_pending_idx" ON "files" ("organization_id", "uploaded_by_membership_id") WHERE "status" = 'pending';

CREATE TABLE "deliverable_versions" (
  "id"                         UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id"            UUID           NOT NULL,
  "deliverable_id"             UUID           NOT NULL,
  "version_no"                 INTEGER        NOT NULL,
  "file_id"                    UUID           NOT NULL,
  "note"                       TEXT,
  "created_by_membership_id"   UUID           NOT NULL,
  "created_at"                 TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "deliverable_versions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "deliverable_versions_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "deliverable_versions_number_key" UNIQUE ("organization_id", "deliverable_id", "version_no"),
  CONSTRAINT "deliverable_versions_file_key" UNIQUE ("organization_id", "file_id"),
  CONSTRAINT "deliverable_versions_org_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "deliverable_versions_deliverable_fkey" FOREIGN KEY ("organization_id", "deliverable_id")
    REFERENCES "deliverables" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "deliverable_versions_file_fkey" FOREIGN KEY ("organization_id", "file_id")
    REFERENCES "files" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "deliverable_versions_creator_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id")
    REFERENCES "memberships" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "deliverable_versions_number_positive" CHECK ("version_no" >= 1),
  CONSTRAINT "deliverable_versions_note_len" CHECK ("note" IS NULL OR length("note") <= 500)
);

-- ---------------------------------------------------------------------------
-- 2. Guards
-- ---------------------------------------------------------------------------
-- File lifecycle: pending -> uploaded -> clean | quarantined. Only plan_worker may write the scan verdict.
-- (Trigger functions run as the invoking role, so current_user is the connection's role.)
CREATE FUNCTION "plan_files_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW."status" <> OLD."status" THEN
    IF OLD."status" = 'pending' AND NEW."status" = 'uploaded' THEN
      NULL;
    ELSIF OLD."status" = 'pending' AND NEW."status" = 'rejected' THEN
      NULL;
    ELSIF OLD."status" = 'uploaded' AND NEW."status" IN ('clean', 'quarantined') THEN
      IF current_user <> 'plan_worker' THEN
        RAISE EXCEPTION 'only the scan worker may mark a file % (current role %)', NEW."status", current_user
          USING ERRCODE = '42501';
      END IF;
    ELSE
      RAISE EXCEPTION 'illegal file status change % -> %', OLD."status", NEW."status" USING ERRCODE = '23514';
    END IF;
  END IF;
  -- a final state is final
  IF OLD."status" IN ('clean', 'quarantined', 'rejected') AND NEW."status" <> OLD."status" THEN
    RAISE EXCEPTION 'illegal file status change % -> %', OLD."status", NEW."status" USING ERRCODE = '23514';
  END IF;
  -- a verdict is final
  IF OLD."status" IN ('clean', 'quarantined') AND (
       NEW."scan_signature" IS DISTINCT FROM OLD."scan_signature"
    OR NEW."scanned_at" IS DISTINCT FROM OLD."scanned_at"
    OR NEW."detected_mime" IS DISTINCT FROM OLD."detected_mime") THEN
    RAISE EXCEPTION 'the scan verdict of a file is final' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "files_guard" BEFORE UPDATE ON "files"
  FOR EACH ROW EXECUTE FUNCTION "plan_files_guard"();

-- Versions: append-only, one per upload, and only for a file that was uploaded FOR that deliverable.
CREATE FUNCTION "plan_deliverable_version_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_project uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'deliverable versions are immutable' USING ERRCODE = '42501';
  END IF;
  SELECT d."project_id" INTO v_project FROM "deliverables" d
   WHERE d."organization_id" = NEW."organization_id" AND d."id" = NEW."deliverable_id";
  IF v_project IS NULL THEN
    RAISE EXCEPTION 'deliverable not found' USING ERRCODE = '23503';
  END IF;
  PERFORM "plan_assert_project_writable"(NEW."organization_id", v_project);
  IF NOT EXISTS (
    SELECT 1 FROM "files" f
     WHERE f."organization_id" = NEW."organization_id" AND f."id" = NEW."file_id"
       AND f."resource_type" = 'deliverable' AND f."resource_id" = NEW."deliverable_id"
       AND f."status" <> 'pending'
  ) THEN
    RAISE EXCEPTION 'the file was not uploaded for this deliverable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "deliverable_versions_guard" BEFORE INSERT OR UPDATE OR DELETE ON "deliverable_versions"
  FOR EACH ROW EXECUTE FUNCTION "plan_deliverable_version_guard"();

-- ---------------------------------------------------------------------------
-- 3. Row-level security
-- ---------------------------------------------------------------------------
ALTER TABLE "files" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "files" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "files"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

ALTER TABLE "deliverable_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "deliverable_versions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "deliverable_versions"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- 4. Grants (explicit: no default grants)
-- ---------------------------------------------------------------------------
REVOKE ALL ON "files", "deliverable_versions" FROM PUBLIC;
REVOKE ALL ON "files", "deliverable_versions" FROM plan_app;
REVOKE ALL ON "files", "deliverable_versions" FROM plan_worker;
REVOKE ALL ON FUNCTION "plan_files_guard"(), "plan_deliverable_version_guard"() FROM PUBLIC, plan_app; -- trigger-only

-- API: create the intent, record the verification (pending -> uploaded). Never the verdict (guard above).
GRANT SELECT, INSERT ON "files" TO plan_app;
GRANT UPDATE ("status", "detected_mime", "completed_at", "reject_reason", "updated_at") ON "files" TO plan_app;
GRANT SELECT, INSERT ON "deliverable_versions" TO plan_app;
-- FOR UPDATE on the deliverable row serializes version numbering
-- (plan_app already holds SELECT, UPDATE on deliverables from the projects migration).

-- Worker: read the file it scans and write the verdict, nothing else.
GRANT SELECT ON "files" TO plan_worker;
GRANT UPDATE ("status", "scan_signature", "scanned_at", "updated_at") ON "files" TO plan_worker;
