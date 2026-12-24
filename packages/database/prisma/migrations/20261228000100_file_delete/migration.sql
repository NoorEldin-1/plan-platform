-- Deleting a file: it disappears from every list and cannot be opened any more. The row stays (audit trail, version
-- numbers, foreign keys), like a deleted project or task. The API decides who may do it and refuses files in use.
ALTER TABLE "files"
  ADD COLUMN "deleted_at" TIMESTAMPTZ(3),
  ADD COLUMN "deleted_by_membership_id" UUID,
  ADD CONSTRAINT "files_deleted_by_fkey" FOREIGN KEY ("organization_id", "deleted_by_membership_id")
    REFERENCES "memberships" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "files_deleted_by_whom" CHECK (("deleted_at" IS NULL) = ("deleted_by_membership_id" IS NULL));

GRANT UPDATE ("deleted_at", "deleted_by_membership_id") ON "files" TO plan_app;
