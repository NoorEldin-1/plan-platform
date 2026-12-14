-- Fix wave 2 / Task D: legal holds (spec: "support authorized export, deletion policies, and legal holds when required
-- by the deploying company"). A hold on one project or one user's data blocks deletion of that data and the worker's
-- retention purge until an administrator releases it. A release keeps the row (the history is evidence).

CREATE TABLE "legal_holds" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "project_id" UUID,
    "user_id" UUID,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "placed_by_membership_id" UUID NOT NULL,
    "placed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "released_by_membership_id" UUID,
    "released_at" TIMESTAMPTZ(3),
    "release_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "legal_holds_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "legal_holds_organization_id_id_key" ON "legal_holds"("organization_id", "id");
-- One active hold per subject (a released one can be placed again).
CREATE UNIQUE INDEX "legal_holds_active_project_key" ON "legal_holds"("organization_id", "project_id") WHERE "status" = 'active' AND "scope" = 'project';
CREATE UNIQUE INDEX "legal_holds_active_user_key" ON "legal_holds"("organization_id", "user_id") WHERE "status" = 'active' AND "scope" = 'user';
CREATE INDEX "legal_holds_org_placed_idx" ON "legal_holds"("organization_id", "placed_at" DESC);

ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_project_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_user_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_placed_by_fkey" FOREIGN KEY ("organization_id", "placed_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_released_by_fkey" FOREIGN KEY ("organization_id", "released_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "legal_holds"
  ADD CONSTRAINT "legal_holds_scope_known" CHECK ("scope" IN ('project', 'user')),
  ADD CONSTRAINT "legal_holds_status_known" CHECK ("status" IN ('active', 'released')),
  -- exactly the subject of the scope
  ADD CONSTRAINT "legal_holds_subject_shape" CHECK (
    ("scope" = 'project' AND "project_id" IS NOT NULL AND "user_id" IS NULL)
    OR ("scope" = 'user' AND "user_id" IS NOT NULL AND "project_id" IS NULL)),
  ADD CONSTRAINT "legal_holds_reason_length" CHECK (length(btrim("reason")) BETWEEN 1 AND 1000),
  ADD CONSTRAINT "legal_holds_release_shape" CHECK (
    ("status" = 'active' AND "released_at" IS NULL AND "released_by_membership_id" IS NULL AND "release_reason" IS NULL)
    OR ("status" = 'released' AND "released_at" IS NOT NULL AND "released_by_membership_id" IS NOT NULL
        AND length(btrim(coalesce("release_reason", ''))) BETWEEN 1 AND 1000)),
  ADD CONSTRAINT "legal_holds_version_positive" CHECK ("version" >= 1);

CREATE TRIGGER "legal_holds_bump_version" BEFORE UPDATE ON "legal_holds"
  FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();

-- A release is final: the same hold never becomes active again (place a new one), and its subject, reason and
-- placement never change.
CREATE FUNCTION "plan_legal_hold_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD."status" = 'released' THEN
    RAISE EXCEPTION 'a released legal hold cannot change' USING ERRCODE = '23514';
  END IF;
  IF NEW."scope" IS DISTINCT FROM OLD."scope" OR NEW."project_id" IS DISTINCT FROM OLD."project_id"
     OR NEW."user_id" IS DISTINCT FROM OLD."user_id" OR NEW."reason" IS DISTINCT FROM OLD."reason"
     OR NEW."placed_by_membership_id" IS DISTINCT FROM OLD."placed_by_membership_id"
     OR NEW."placed_at" IS DISTINCT FROM OLD."placed_at" THEN
    RAISE EXCEPTION 'a legal hold keeps its subject, reason and placement' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION "plan_legal_hold_guard"() FROM PUBLIC;
CREATE TRIGGER "legal_holds_guard" BEFORE UPDATE ON "legal_holds"
  FOR EACH ROW EXECUTE FUNCTION "plan_legal_hold_guard"();

ALTER TABLE "legal_holds" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "legal_holds" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "legal_holds" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- The API places and releases holds and every deletion path reads them; the worker reads them before it purges.
-- Nobody deletes a hold.
REVOKE ALL ON "legal_holds" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT ON "legal_holds" TO plan_app;
GRANT UPDATE ("status", "released_by_membership_id", "released_at", "release_reason", "version", "updated_at") ON "legal_holds" TO plan_app;
GRANT SELECT ON "legal_holds" TO plan_worker;

-- The retention purge skips the ai_usage rows of a user under a hold, so the worker may read who made each request
-- (never the prompt or the output).
GRANT SELECT ("actor_user_id") ON "ai_usage" TO plan_worker;
