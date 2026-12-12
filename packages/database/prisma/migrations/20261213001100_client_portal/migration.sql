-- Task 3.11: client portal. A client (an external identity with a `client` membership) sees a project only through an
-- active row in client_access_grants, and inside it only what staff explicitly shared in client_shares.

CREATE TABLE "client_access_grants" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    -- The project-scoped `client` role grant created together with this access (revoked together with it).
    "role_grant_id" UUID,
    "granted_by_membership_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "revoked_by_membership_id" UUID,

    CONSTRAINT "client_access_grants_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "client_shares" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    -- What is shared; `content_version` is reserved for the content approvals (task 3.3).
    "resource_type" TEXT NOT NULL,
    "resource_id" UUID NOT NULL,
    -- The exact revision a client may see and decide on (a deliverable's version number); NULL for unversioned things.
    "revision" INTEGER,
    -- Who may see it: every client with access to the project ('all') or only the named recipients ('named').
    "audience" TEXT NOT NULL DEFAULT 'all',
    "shared_by_membership_id" UUID NOT NULL,
    "shared_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "unshared_at" TIMESTAMPTZ(3),
    "unshared_by_membership_id" UUID,

    CONSTRAINT "client_shares_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "client_share_recipients" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "share_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_share_recipients_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "client_access_grants_organization_id_id_key" ON "client_access_grants"("organization_id", "id");
CREATE UNIQUE INDEX "client_access_grants_active_key" ON "client_access_grants"("organization_id", "project_id", "membership_id") WHERE "revoked_at" IS NULL;
CREATE INDEX "client_access_grants_organization_id_membership_id_idx" ON "client_access_grants"("organization_id", "membership_id");
CREATE INDEX "client_access_grants_organization_id_project_id_idx" ON "client_access_grants"("organization_id", "project_id");
CREATE UNIQUE INDEX "client_shares_organization_id_id_key" ON "client_shares"("organization_id", "id");
CREATE UNIQUE INDEX "client_shares_active_key" ON "client_shares"("organization_id", "resource_type", "resource_id") WHERE "unshared_at" IS NULL;
CREATE UNIQUE INDEX "client_share_recipients_organization_id_id_key" ON "client_share_recipients"("organization_id", "id");
CREATE UNIQUE INDEX "client_share_recipients_share_membership_key" ON "client_share_recipients"("organization_id", "share_id", "membership_id");
CREATE INDEX "client_share_recipients_organization_id_membership_id_idx" ON "client_share_recipients"("organization_id", "membership_id");
CREATE INDEX "client_shares_organization_id_project_id_idx" ON "client_shares"("organization_id", "project_id");

ALTER TABLE "client_access_grants" ADD CONSTRAINT "client_access_grants_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "client_access_grants" ADD CONSTRAINT "client_access_grants_project_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "client_access_grants" ADD CONSTRAINT "client_access_grants_membership_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "client_access_grants" ADD CONSTRAINT "client_access_grants_role_grant_fkey" FOREIGN KEY ("organization_id", "role_grant_id") REFERENCES "membership_role_grants"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "client_access_grants" ADD CONSTRAINT "client_access_grants_granted_by_fkey" FOREIGN KEY ("organization_id", "granted_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "client_access_grants" ADD CONSTRAINT "client_access_grants_revoked_by_fkey" FOREIGN KEY ("organization_id", "revoked_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "client_shares" ADD CONSTRAINT "client_shares_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "client_shares" ADD CONSTRAINT "client_shares_project_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "client_shares" ADD CONSTRAINT "client_shares_shared_by_fkey" FOREIGN KEY ("organization_id", "shared_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "client_shares" ADD CONSTRAINT "client_shares_unshared_by_fkey" FOREIGN KEY ("organization_id", "unshared_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "client_share_recipients" ADD CONSTRAINT "client_share_recipients_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "client_share_recipients" ADD CONSTRAINT "client_share_recipients_share_fkey" FOREIGN KEY ("organization_id", "share_id") REFERENCES "client_shares"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "client_share_recipients" ADD CONSTRAINT "client_share_recipients_membership_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "client_shares"
  ADD CONSTRAINT "client_shares_audience_known" CHECK ("audience" IN ('all', 'named')),
  ADD CONSTRAINT "client_shares_type_known" CHECK ("resource_type" IN ('milestone', 'deliverable', 'comment', 'content_version')),
  ADD CONSTRAINT "client_shares_revision_positive" CHECK ("revision" IS NULL OR "revision" >= 1),
  ADD CONSTRAINT "client_shares_deliverable_has_revision" CHECK ("resource_type" <> 'deliverable' OR "revision" IS NOT NULL),
  ADD CONSTRAINT "client_shares_unshare_consistent" CHECK (("unshared_at" IS NULL) = ("unshared_by_membership_id" IS NULL));
ALTER TABLE "client_access_grants"
  ADD CONSTRAINT "client_access_grants_revoke_consistent" CHECK (("revoked_at" IS NULL) = ("revoked_by_membership_id" IS NULL));

-- Row-level security -------------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['client_access_grants', 'client_shares', 'client_share_recipients']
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

-- Grants: explicit, nothing by default (rows are revoked / unshared, never deleted) --------------------
REVOKE ALL ON "client_access_grants", "client_shares", "client_share_recipients" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE ON "client_access_grants", "client_shares" TO plan_app;
-- Recipients of a share are replaced by a new share row, never edited: insert and read only.
GRANT SELECT, INSERT ON "client_share_recipients" TO plan_app;
