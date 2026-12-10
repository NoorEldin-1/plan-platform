-- Task 1.10: an invitation carries the scope its role will be granted at.
-- The permissions engine only lets some default roles exist at organization
-- scope (Owner, Executive); everyone else is granted at workspace or department
-- scope, so "role + email" alone cannot describe what accepting grants.
-- Existing rows keep meaning "whole organization". Same shape rule as
-- membership_role_grants.grants_scope_shape; workspace/department existence is
-- checked by the grant trigger when the invitation is accepted.
ALTER TABLE "invitations"
  ADD COLUMN "scope_type" "scope_type" NOT NULL DEFAULT 'organization',
  ADD COLUMN "scope_id" UUID;

ALTER TABLE "invitations"
  ADD CONSTRAINT "invitations_scope_shape" CHECK (
    ("scope_type" = 'organization' AND "scope_id" IS NULL)
    OR ("scope_type" <> 'organization' AND "scope_id" IS NOT NULL)
  );
