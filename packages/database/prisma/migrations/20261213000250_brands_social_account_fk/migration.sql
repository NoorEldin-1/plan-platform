-- Task 3.1: account-to-brand assignment is social_accounts.brand_id (created by 3.4); it now references brands.
-- Org-aware composite FK, like every other tenant reference. A brand with accounts cannot be deleted.
-- 3.4 shipped brand_id without a foreign key, so a database may hold values that name no brand of the account's
-- organization. Clear them first (the migration owner bypasses RLS) or the constraint could not be added.
UPDATE "social_accounts" sa SET "brand_id" = NULL
 WHERE sa."brand_id" IS NOT NULL
   AND NOT EXISTS (
     SELECT 1 FROM "brands" b WHERE b."id" = sa."brand_id" AND b."organization_id" = sa."organization_id"
   );

ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_organization_id_brand_id_fkey"
  FOREIGN KEY ("organization_id", "brand_id") REFERENCES "brands"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
