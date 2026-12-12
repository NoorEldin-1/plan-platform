-- Task 2.3 (task state machine): append-only status history, frozen submissions and their file references.
--
--   task_status_history      every status change of a task (who, when, why, from/to, revision). Append-only: the
--                            runtime role holds neither UPDATE nor DELETE, and a trigger refuses both for anyone.
--   task_submissions         one frozen row per submission (strictly increasing revisions; a material edit after approval skips one). Immutable.
--   task_submission_items    the exact files (and deliverable versions) a submission references, with the name,
--                            size and checksum as they were at submission time. Immutable.
--
-- Trust boundaries enforced IN THE DATABASE (not only in the API):
--   * a submission can only be inserted while its task is `submitted`, with a revision above every earlier one;
--   * an item may only reference a CLEAN file that was uploaded to that task or belongs to a version of a
--     deliverable of the same project;
--   * history and submissions can never be edited or removed.
-- Foreign keys are org-aware composites; nothing cascades. Every table: RLS FORCED + explicit grants.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE "task_submissions" (
  "id"                          UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id"             UUID           NOT NULL,
  "project_id"                  UUID           NOT NULL,
  "task_id"                     UUID           NOT NULL,
  "revision"                    INTEGER        NOT NULL,
  "submitted_by_membership_id"  UUID           NOT NULL,
  "note"                        TEXT,
  "acceptance_snapshot"         JSONB          NOT NULL DEFAULT '[]',
  "submitted_at"                TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "task_submissions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "task_submissions_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "task_submissions_revision_key" UNIQUE ("organization_id", "task_id", "revision"),
  CONSTRAINT "task_submissions_org_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "task_submissions_task_fkey" FOREIGN KEY ("organization_id", "project_id", "task_id")
    REFERENCES "tasks" ("organization_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "task_submissions_submitter_fkey" FOREIGN KEY ("organization_id", "submitted_by_membership_id")
    REFERENCES "memberships" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "task_submissions_revision_positive" CHECK ("revision" >= 1),
  CONSTRAINT "task_submissions_note_len" CHECK ("note" IS NULL OR length("note") <= 2000),
  CONSTRAINT "task_submissions_snapshot_array" CHECK (jsonb_typeof("acceptance_snapshot") = 'array')
);

CREATE TABLE "task_submission_items" (
  "id"                       UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id"          UUID           NOT NULL,
  "submission_id"            UUID           NOT NULL,
  "position"                 INTEGER        NOT NULL,
  "file_id"                  UUID           NOT NULL,
  "deliverable_version_id"   UUID,
  "file_name"                TEXT           NOT NULL,
  "mime"                     TEXT           NOT NULL,
  "size_bytes"               BIGINT         NOT NULL,
  "sha256"                   TEXT           NOT NULL,
  "created_at"               TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "task_submission_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "task_submission_items_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "task_submission_items_file_key" UNIQUE ("organization_id", "submission_id", "file_id"),
  CONSTRAINT "task_submission_items_org_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "task_submission_items_submission_fkey" FOREIGN KEY ("organization_id", "submission_id")
    REFERENCES "task_submissions" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "task_submission_items_file_fkey" FOREIGN KEY ("organization_id", "file_id")
    REFERENCES "files" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "task_submission_items_version_fkey" FOREIGN KEY ("organization_id", "deliverable_version_id")
    REFERENCES "deliverable_versions" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "task_submission_items_position_nonneg" CHECK ("position" >= 0),
  CONSTRAINT "task_submission_items_size_nonneg" CHECK ("size_bytes" >= 0)
);
CREATE INDEX "task_submission_items_submission_idx" ON "task_submission_items" ("organization_id", "submission_id", "position");
CREATE INDEX "task_submission_items_file_idx" ON "task_submission_items" ("organization_id", "file_id");

CREATE TABLE "task_status_history" (
  "id"                    UUID           NOT NULL DEFAULT gen_random_uuid(),
  "seq"                   BIGINT         GENERATED ALWAYS AS IDENTITY,
  "organization_id"       UUID           NOT NULL,
  "project_id"            UUID           NOT NULL,
  "task_id"               UUID           NOT NULL,
  "from_status"           "task_status",
  "to_status"             "task_status"  NOT NULL,
  "action"                TEXT           NOT NULL,
  -- NULL: the system acted (an automatic approval, for example).
  "actor_membership_id"   UUID,
  "reason"                TEXT,
  -- Submission revision of the task when the change happened (0: never submitted).
  "revision"              INTEGER        NOT NULL DEFAULT 0,
  "submission_id"         UUID,
  "approval_request_id"   UUID,
  -- The task's `version` after the change.
  "task_version"          INTEGER        NOT NULL,
  "meta"                  JSONB          NOT NULL DEFAULT '{}',
  "created_at"            TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "task_status_history_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "task_status_history_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "task_status_history_org_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "task_status_history_task_fkey" FOREIGN KEY ("organization_id", "project_id", "task_id")
    REFERENCES "tasks" ("organization_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "task_status_history_actor_fkey" FOREIGN KEY ("organization_id", "actor_membership_id")
    REFERENCES "memberships" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "task_status_history_submission_fkey" FOREIGN KEY ("organization_id", "submission_id")
    REFERENCES "task_submissions" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "task_status_history_action_shape" CHECK ("action" ~ '^[a-z][a-z_]{1,39}$'),
  CONSTRAINT "task_status_history_reason_len" CHECK ("reason" IS NULL OR length("reason") <= 2000),
  CONSTRAINT "task_status_history_revision_nonneg" CHECK ("revision" >= 0),
  CONSTRAINT "task_status_history_version_positive" CHECK ("task_version" >= 1),
  CONSTRAINT "task_status_history_meta_object" CHECK (jsonb_typeof("meta") = 'object')
);
CREATE INDEX "task_status_history_task_idx" ON "task_status_history" ("organization_id", "task_id", "seq" DESC);
CREATE INDEX "task_status_history_project_idx" ON "task_status_history" ("organization_id", "project_id", "created_at" DESC);

-- ---------------------------------------------------------------------------
-- 2. Guards
-- ---------------------------------------------------------------------------
-- History and submissions are append-only for everybody.
CREATE FUNCTION "plan_task_states_immutable"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'task_states_immutable: % rows are append-only', TG_TABLE_NAME USING ERRCODE = '42501';
END
$$;
CREATE TRIGGER "task_status_history_immutable" BEFORE UPDATE OR DELETE ON "task_status_history"
  FOR EACH ROW EXECUTE FUNCTION "plan_task_states_immutable"();
CREATE TRIGGER "task_submissions_immutable" BEFORE UPDATE OR DELETE ON "task_submissions"
  FOR EACH ROW EXECUTE FUNCTION "plan_task_states_immutable"();
CREATE TRIGGER "task_submission_items_immutable" BEFORE UPDATE OR DELETE ON "task_submission_items"
  FOR EACH ROW EXECUTE FUNCTION "plan_task_states_immutable"();

-- A submission: the task must be `submitted` right now, in a writable project, and the revision is the next one.
CREATE FUNCTION "plan_task_submission_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_status "task_status";
  v_last integer;
BEGIN
  PERFORM "plan_assert_project_writable"(NEW."organization_id", NEW."project_id");
  SELECT t."status" INTO v_status FROM "tasks" t
   WHERE t."organization_id" = NEW."organization_id" AND t."id" = NEW."task_id" AND t."deleted_at" IS NULL
   FOR UPDATE;
  IF v_status IS DISTINCT FROM 'submitted' THEN
    RAISE EXCEPTION 'task_submission_state: a submission needs a task in the submitted state' USING ERRCODE = '23514';
  END IF;
  SELECT COALESCE(MAX(s."revision"), 0) INTO v_last FROM "task_submissions" s
   WHERE s."organization_id" = NEW."organization_id" AND s."task_id" = NEW."task_id";
  IF NEW."revision" <= v_last THEN
    RAISE EXCEPTION 'task_submission_revision: the revision must be greater than %', v_last USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "task_submissions_guard" BEFORE INSERT ON "task_submissions"
  FOR EACH ROW EXECUTE FUNCTION "plan_task_submission_guard"();

-- An item: a CLEAN file of that task, or the file of a deliverable version of the same project.
CREATE FUNCTION "plan_task_submission_item_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_task uuid;
  v_project uuid;
  v_ok boolean;
BEGIN
  SELECT s."task_id", s."project_id" INTO v_task, v_project FROM "task_submissions" s
   WHERE s."organization_id" = NEW."organization_id" AND s."id" = NEW."submission_id";
  IF v_task IS NULL THEN
    RAISE EXCEPTION 'task_submission_item: unknown submission' USING ERRCODE = '23503';
  END IF;
  IF NEW."deliverable_version_id" IS NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM "files" f
       WHERE f."organization_id" = NEW."organization_id" AND f."id" = NEW."file_id"
         AND f."resource_type" = 'task' AND f."resource_id" = v_task AND f."status" = 'clean'
    ) INTO v_ok;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM "deliverable_versions" v
        JOIN "deliverables" d ON d."organization_id" = v."organization_id" AND d."id" = v."deliverable_id"
        JOIN "files" f ON f."organization_id" = v."organization_id" AND f."id" = v."file_id"
       WHERE v."organization_id" = NEW."organization_id" AND v."id" = NEW."deliverable_version_id"
         AND v."file_id" = NEW."file_id" AND d."project_id" = v_project AND f."status" = 'clean'
    ) INTO v_ok;
  END IF;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'task_submission_item: the file is not a clean file of this task or project' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "task_submission_items_guard" BEFORE INSERT ON "task_submission_items"
  FOR EACH ROW EXECUTE FUNCTION "plan_task_submission_item_guard"();

-- ---------------------------------------------------------------------------
-- 3. Row-level security
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['task_submissions', 'task_submission_items', 'task_status_history']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$
      CREATE POLICY tenant_isolation ON %I
        AS PERMISSIVE FOR ALL
        USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
        WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
    $p$, t);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- 4. Grants (explicit: no default grants; nothing here is ever updated or deleted)
-- ---------------------------------------------------------------------------
REVOKE ALL ON "task_submissions", "task_submission_items", "task_status_history" FROM PUBLIC, plan_app, plan_worker;
REVOKE ALL ON FUNCTION "plan_task_states_immutable"(), "plan_task_submission_guard"(), "plan_task_submission_item_guard"()
  FROM PUBLIC, plan_app; -- trigger-only
GRANT SELECT, INSERT ON "task_submissions", "task_submission_items", "task_status_history" TO plan_app;
