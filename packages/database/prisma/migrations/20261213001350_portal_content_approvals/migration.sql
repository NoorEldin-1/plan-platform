-- Task 3.3b: client approval of content through the client portal.
-- A frozen content version is shared with NAMED clients (client_shares, resource_type 'content_version', resource_id
-- = the content version id, revision = its version number). Content belongs to a brand, not to a project, so such a
-- share has no project: project_id is optional for this one type and required for every other.

ALTER TABLE "client_shares" ALTER COLUMN "project_id" DROP NOT NULL;

ALTER TABLE "client_shares"
  ADD CONSTRAINT "client_shares_project_required" CHECK ("project_id" IS NOT NULL OR "resource_type" = 'content_version'),
  ADD CONSTRAINT "client_shares_content_shape" CHECK ("resource_type" <> 'content_version' OR ("audience" = 'named' AND "revision" IS NOT NULL AND "project_id" IS NULL));
