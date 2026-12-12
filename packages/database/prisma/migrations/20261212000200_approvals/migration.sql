-- Task 2.9 (approval engine): versioned templates, requests, steps, recorded approvers, decisions and
-- delegations. Tables and constraints below the "Raw SQL" marker (RLS, CHECKs, partial unique
-- indexes, guard triggers, grants) cannot be expressed in Prisma.
--
-- Principles
--   * every table carries organization_id; every foreign key is org-aware (composite);
--   * decisions and template versions are APPEND-ONLY (plan_app: SELECT + INSERT, no UPDATE/DELETE policy);
--   * no approval table is ever deleted from at runtime: history is the product;
--   * "one decision per approver per step" is a UNIQUE constraint, and a decision can only be inserted for
--     an ASSIGNED approver (composite FK), on an ACTIVE step of a PENDING request, at the frozen revision
--     (guard trigger): the database refuses stale or duplicate decisions even if the service has a bug.

-- CreateEnum
CREATE TYPE "approval_request_status" AS ENUM ('pending', 'approved', 'rejected', 'changes_requested', 'cancelled', 'superseded');

-- CreateEnum
CREATE TYPE "approval_step_status" AS ENUM ('waiting', 'active', 'approved', 'rejected', 'changes_requested', 'skipped', 'closed');

-- CreateEnum
CREATE TYPE "approval_decision_kind" AS ENUM ('approve', 'reject', 'request_changes');

-- CreateEnum
CREATE TYPE "approval_approver_source" AS ENUM ('resolved', 'exception_owner', 'escalation');

-- CreateEnum
CREATE TYPE "approval_approver_status" AS ENUM ('pending', 'decided', 'closed');

-- CreateTable
CREATE TABLE "approval_templates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "resource_type" TEXT NOT NULL,
    "latest_version" INTEGER NOT NULL DEFAULT 1,
    "archived_at" TIMESTAMPTZ(3),
    "created_by_membership_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_template_versions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "definition" JSONB NOT NULL,
    "created_by_membership_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_template_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "template_version_id" UUID NOT NULL,
    "template_version" INTEGER NOT NULL,
    "template_key" TEXT NOT NULL,
    "resource_type" TEXT NOT NULL,
    "resource_id" UUID NOT NULL,
    "resource_revision" INTEGER NOT NULL,
    "submitter_membership_id" UUID NOT NULL,
    "status" "approval_request_status" NOT NULL DEFAULT 'pending',
    "data" JSONB NOT NULL DEFAULT '{}',
    "definition" JSONB NOT NULL,
    "supersedes_request_id" UUID,
    "current_step_index" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 1,
    "final_reason" TEXT,
    "closed_by_membership_id" UUID,
    "correlation_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ(3),

    CONSTRAINT "approval_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_request_steps" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "step_index" INTEGER NOT NULL,
    "step_key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "approval_step_status" NOT NULL DEFAULT 'waiting',
    "rule_mode" TEXT NOT NULL,
    "quorum_required" INTEGER,
    "activation_result" JSONB,
    "rule_result" JSONB,
    "exception_routed" BOOLEAN NOT NULL DEFAULT false,
    "unroutable" BOOLEAN NOT NULL DEFAULT false,
    "activated_at" TIMESTAMPTZ(3),
    "due_at" TIMESTAMPTZ(3),
    "reminder_at" TIMESTAMPTZ(3),
    "escalation_at" TIMESTAMPTZ(3),
    "reminded_at" TIMESTAMPTZ(3),
    "escalated_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "approval_request_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_step_approvers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "step_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "source" "approval_approver_source" NOT NULL DEFAULT 'resolved',
    "status" "approval_approver_status" NOT NULL DEFAULT 'pending',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_step_approvers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_decisions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "step_id" UUID NOT NULL,
    "approver_membership_id" UUID NOT NULL,
    "actor_membership_id" UUID NOT NULL,
    "delegation_id" UUID,
    "decision" "approval_decision_kind" NOT NULL,
    "reason" TEXT,
    "resource_revision" INTEGER NOT NULL,
    "request_version" INTEGER NOT NULL,
    "rule_result" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_delegations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "delegator_membership_id" UUID NOT NULL,
    "delegate_membership_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "resource_types" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "reason" TEXT,
    "created_by_membership_id" UUID NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "revoked_by_membership_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_delegations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "approval_templates_organization_id_resource_type_idx" ON "approval_templates"("organization_id", "resource_type");

-- CreateIndex
CREATE UNIQUE INDEX "approval_templates_organization_id_id_key" ON "approval_templates"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_templates_organization_id_key_key" ON "approval_templates"("organization_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "approval_template_versions_organization_id_id_key" ON "approval_template_versions"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_template_versions_organization_id_template_id_vers_key" ON "approval_template_versions"("organization_id", "template_id", "version");

-- CreateIndex
CREATE INDEX "approval_requests_organization_id_status_idx" ON "approval_requests"("organization_id", "status");

-- CreateIndex
CREATE INDEX "approval_requests_organization_id_resource_type_resource_id_idx" ON "approval_requests"("organization_id", "resource_type", "resource_id");

-- CreateIndex
CREATE INDEX "approval_requests_organization_id_submitter_membership_id_idx" ON "approval_requests"("organization_id", "submitter_membership_id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_requests_organization_id_id_key" ON "approval_requests"("organization_id", "id");

-- CreateIndex
CREATE INDEX "approval_request_steps_organization_id_status_due_at_idx" ON "approval_request_steps"("organization_id", "status", "due_at");

-- CreateIndex
CREATE UNIQUE INDEX "approval_request_steps_organization_id_id_key" ON "approval_request_steps"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_request_steps_organization_id_request_id_id_key" ON "approval_request_steps"("organization_id", "request_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_request_steps_organization_id_request_id_step_inde_key" ON "approval_request_steps"("organization_id", "request_id", "step_index");

-- CreateIndex
CREATE INDEX "approval_step_approvers_organization_id_membership_id_statu_idx" ON "approval_step_approvers"("organization_id", "membership_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "approval_step_approvers_organization_id_id_key" ON "approval_step_approvers"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_step_approvers_organization_id_step_id_membership__key" ON "approval_step_approvers"("organization_id", "step_id", "membership_id");

-- CreateIndex
CREATE INDEX "approval_decisions_organization_id_request_id_created_at_idx" ON "approval_decisions"("organization_id", "request_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "approval_decisions_organization_id_id_key" ON "approval_decisions"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_decisions_organization_id_step_id_approver_members_key" ON "approval_decisions"("organization_id", "step_id", "approver_membership_id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_decisions_organization_id_step_id_actor_membership_key" ON "approval_decisions"("organization_id", "step_id", "actor_membership_id");

-- CreateIndex
CREATE INDEX "approval_delegations_organization_id_delegate_membership_id_idx" ON "approval_delegations"("organization_id", "delegate_membership_id", "starts_at", "ends_at");

-- CreateIndex
CREATE INDEX "approval_delegations_organization_id_delegator_membership_i_idx" ON "approval_delegations"("organization_id", "delegator_membership_id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_delegations_organization_id_id_key" ON "approval_delegations"("organization_id", "id");

-- AddForeignKey
ALTER TABLE "approval_templates" ADD CONSTRAINT "approval_templates_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_templates" ADD CONSTRAINT "approval_templates_organization_id_created_by_membership_i_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_template_versions" ADD CONSTRAINT "approval_template_versions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_template_versions" ADD CONSTRAINT "approval_template_versions_organization_id_template_id_fkey" FOREIGN KEY ("organization_id", "template_id") REFERENCES "approval_templates"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_template_versions" ADD CONSTRAINT "approval_template_versions_organization_id_created_by_memb_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_organization_id_template_id_fkey" FOREIGN KEY ("organization_id", "template_id") REFERENCES "approval_templates"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_organization_id_template_version_id_fkey" FOREIGN KEY ("organization_id", "template_version_id") REFERENCES "approval_template_versions"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_organization_id_submitter_membership_id_fkey" FOREIGN KEY ("organization_id", "submitter_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_organization_id_closed_by_membership_id_fkey" FOREIGN KEY ("organization_id", "closed_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_organization_id_supersedes_request_id_fkey" FOREIGN KEY ("organization_id", "supersedes_request_id") REFERENCES "approval_requests"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_request_steps" ADD CONSTRAINT "approval_request_steps_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_request_steps" ADD CONSTRAINT "approval_request_steps_organization_id_request_id_fkey" FOREIGN KEY ("organization_id", "request_id") REFERENCES "approval_requests"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_step_approvers" ADD CONSTRAINT "approval_step_approvers_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_step_approvers" ADD CONSTRAINT "approval_step_approvers_organization_id_request_id_fkey" FOREIGN KEY ("organization_id", "request_id") REFERENCES "approval_requests"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_step_approvers" ADD CONSTRAINT "approval_step_approvers_organization_id_request_id_step_id_fkey" FOREIGN KEY ("organization_id", "request_id", "step_id") REFERENCES "approval_request_steps"("organization_id", "request_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_step_approvers" ADD CONSTRAINT "approval_step_approvers_organization_id_membership_id_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_decisions" ADD CONSTRAINT "approval_decisions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_decisions" ADD CONSTRAINT "approval_decisions_organization_id_request_id_fkey" FOREIGN KEY ("organization_id", "request_id") REFERENCES "approval_requests"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_decisions" ADD CONSTRAINT "approval_decisions_organization_id_request_id_step_id_fkey" FOREIGN KEY ("organization_id", "request_id", "step_id") REFERENCES "approval_request_steps"("organization_id", "request_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_decisions" ADD CONSTRAINT "approval_decisions_organization_id_step_id_approver_member_fkey" FOREIGN KEY ("organization_id", "step_id", "approver_membership_id") REFERENCES "approval_step_approvers"("organization_id", "step_id", "membership_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_decisions" ADD CONSTRAINT "approval_decisions_organization_id_actor_membership_id_fkey" FOREIGN KEY ("organization_id", "actor_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_decisions" ADD CONSTRAINT "approval_decisions_organization_id_delegation_id_fkey" FOREIGN KEY ("organization_id", "delegation_id") REFERENCES "approval_delegations"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_delegations" ADD CONSTRAINT "approval_delegations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_delegations" ADD CONSTRAINT "approval_delegations_organization_id_delegator_membership__fkey" FOREIGN KEY ("organization_id", "delegator_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_delegations" ADD CONSTRAINT "approval_delegations_organization_id_delegate_membership_i_fkey" FOREIGN KEY ("organization_id", "delegate_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_delegations" ADD CONSTRAINT "approval_delegations_organization_id_created_by_membership_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_delegations" ADD CONSTRAINT "approval_delegations_organization_id_revoked_by_membership_fkey" FOREIGN KEY ("organization_id", "revoked_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ---------------------------------------------------------------------------
-- Raw SQL: constraints
-- ---------------------------------------------------------------------------
ALTER TABLE "approval_delegations" ALTER COLUMN "resource_types" SET NOT NULL;

ALTER TABLE "approval_templates"
  ADD CONSTRAINT "approval_templates_key_format" CHECK ("key" ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  ADD CONSTRAINT "approval_templates_resource_type_not_blank" CHECK (length(btrim("resource_type")) > 0),
  ADD CONSTRAINT "approval_templates_name_not_blank" CHECK (length(btrim("name")) > 0),
  ADD CONSTRAINT "approval_templates_latest_version_positive" CHECK ("latest_version" >= 1);

ALTER TABLE "approval_template_versions"
  ADD CONSTRAINT "approval_template_versions_version_positive" CHECK ("version" >= 1);

ALTER TABLE "approval_requests"
  ADD CONSTRAINT "approval_requests_positive_numbers" CHECK ("resource_revision" >= 1 AND "version" >= 1 AND "template_version" >= 1),
  ADD CONSTRAINT "approval_requests_closed_iff_not_pending" CHECK (("status" = 'pending') = ("closed_at" IS NULL)),
  ADD CONSTRAINT "approval_requests_step_only_while_pending" CHECK ("status" = 'pending' OR "current_step_index" IS NULL),
  ADD CONSTRAINT "approval_requests_no_self_supersede" CHECK ("supersedes_request_id" IS NULL OR "supersedes_request_id" <> "id");

-- A resource has at most one live (pending) request...
CREATE UNIQUE INDEX "approval_requests_one_pending_per_resource"
  ON "approval_requests" ("organization_id", "resource_type", "resource_id")
  WHERE "status" = 'pending';

-- ...and a revision can be submitted once: re-submitting the same revision is a duplicate unless the
-- earlier request was withdrawn (cancelled) or replaced (superseded).
CREATE UNIQUE INDEX "approval_requests_one_per_revision"
  ON "approval_requests" ("organization_id", "resource_type", "resource_id", "resource_revision")
  WHERE "status" NOT IN ('cancelled', 'superseded');

ALTER TABLE "approval_request_steps"
  ADD CONSTRAINT "approval_request_steps_index_nonneg" CHECK ("step_index" >= 0),
  ADD CONSTRAINT "approval_request_steps_rule_mode" CHECK ("rule_mode" IN ('all', 'any', 'quorum')),
  ADD CONSTRAINT "approval_request_steps_quorum_shape" CHECK (
    ("rule_mode" = 'quorum') = ("quorum_required" IS NOT NULL)
    AND ("quorum_required" IS NULL OR "quorum_required" >= 1)
  );

ALTER TABLE "approval_decisions"
  ADD CONSTRAINT "approval_decisions_reason_required" CHECK (
    "decision" = 'approve' OR ("reason" IS NOT NULL AND length(btrim("reason")) > 0)
  ),
  ADD CONSTRAINT "approval_decisions_positive_numbers" CHECK ("resource_revision" >= 1 AND "request_version" >= 1);

ALTER TABLE "approval_delegations"
  ADD CONSTRAINT "approval_delegations_window" CHECK ("ends_at" > "starts_at"),
  ADD CONSTRAINT "approval_delegations_no_self" CHECK ("delegator_membership_id" <> "delegate_membership_id"),
  ADD CONSTRAINT "approval_delegations_resource_types_bounded" CHECK (cardinality("resource_types") <= 20),
  ADD CONSTRAINT "approval_delegations_revocation_shape" CHECK (("revoked_at" IS NULL) = ("revoked_by_membership_id" IS NULL));

-- ---------------------------------------------------------------------------
-- Raw SQL: guard triggers (run as the invoking role, so RLS applies inside them)
-- ---------------------------------------------------------------------------

-- A closed request never changes again, and the frozen parts of an open one never change.
CREATE FUNCTION "plan_approval_request_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD."status" <> 'pending' THEN
    RAISE EXCEPTION 'approval request % is % and can no longer change', OLD."id", OLD."status"
      USING ERRCODE = '23514';
  END IF;
  IF NEW."organization_id" IS DISTINCT FROM OLD."organization_id"
     OR NEW."template_id" IS DISTINCT FROM OLD."template_id"
     OR NEW."template_version_id" IS DISTINCT FROM OLD."template_version_id"
     OR NEW."template_version" IS DISTINCT FROM OLD."template_version"
     OR NEW."resource_type" IS DISTINCT FROM OLD."resource_type"
     OR NEW."resource_id" IS DISTINCT FROM OLD."resource_id"
     OR NEW."resource_revision" IS DISTINCT FROM OLD."resource_revision"
     OR NEW."submitter_membership_id" IS DISTINCT FROM OLD."submitter_membership_id"
     OR NEW."data" IS DISTINCT FROM OLD."data"
     OR NEW."definition" IS DISTINCT FROM OLD."definition"
  THEN
    RAISE EXCEPTION 'the frozen part of approval request % cannot be changed', OLD."id"
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "approval_requests_guard"
  BEFORE UPDATE ON "approval_requests"
  FOR EACH ROW EXECUTE FUNCTION "plan_approval_request_guard"();

-- A decision is only valid on an ACTIVE step of a PENDING request, for the request's frozen revision.
CREATE FUNCTION "plan_approval_decision_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM "approval_requests" r
      JOIN "approval_request_steps" s
        ON s."organization_id" = r."organization_id" AND s."request_id" = r."id"
     WHERE r."organization_id" = NEW."organization_id"
       AND r."id" = NEW."request_id"
       AND s."id" = NEW."step_id"
       AND r."status" = 'pending'
       AND s."status" = 'active'
       AND r."resource_revision" = NEW."resource_revision"
  ) THEN
    RAISE EXCEPTION 'decision refused: the request is not pending, the step is not active or the revision is stale'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "approval_decisions_guard"
  BEFORE INSERT ON "approval_decisions"
  FOR EACH ROW EXECUTE FUNCTION "plan_approval_decision_guard"();

-- ---------------------------------------------------------------------------
-- Raw SQL: row-level security (tenant isolation, FORCE) and grants
-- ---------------------------------------------------------------------------

-- Mutable tenant tables: one FOR ALL policy keyed on organization_id (DELETE is not granted).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'approval_templates', 'approval_requests', 'approval_request_steps',
    'approval_step_approvers', 'approval_delegations'
  ]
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

-- Append-only evidence: SELECT + INSERT policies only, so UPDATE and DELETE are denied by RLS even
-- if a grant is added by mistake.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['approval_template_versions', 'approval_decisions']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$
      CREATE POLICY tenant_read ON %I
        AS PERMISSIVE FOR SELECT
        USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
    $p$, t);
    EXECUTE format($p$
      CREATE POLICY tenant_append ON %I
        AS PERMISSIVE FOR INSERT
        WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
    $p$, t);
  END LOOP;
END
$$;

-- Explicit grants (REVOKE first: the local bootstrap uses ALTER DEFAULT PRIVILEGES).
REVOKE ALL ON "approval_templates", "approval_template_versions", "approval_requests",
  "approval_request_steps", "approval_step_approvers", "approval_decisions", "approval_delegations"
  FROM PUBLIC, plan_app;
REVOKE ALL ON FUNCTION "plan_approval_request_guard"() FROM PUBLIC, plan_app;
REVOKE ALL ON FUNCTION "plan_approval_decision_guard"() FROM PUBLIC, plan_app;

GRANT SELECT, INSERT, UPDATE ON
  "approval_templates", "approval_requests", "approval_request_steps",
  "approval_step_approvers", "approval_delegations"
TO plan_app;
GRANT SELECT, INSERT ON "approval_template_versions", "approval_decisions" TO plan_app;
