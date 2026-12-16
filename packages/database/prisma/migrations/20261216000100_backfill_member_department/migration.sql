-- Members who joined through a department-scoped invitation were never placed in that department
-- (accepting now sets it). Place them now: only members with no department whose active department
-- grants all point at one single department. Anyone with grants in several departments is left as is.
UPDATE "memberships" m
SET "department_id" = g.dept, "updated_at" = CURRENT_TIMESTAMP
FROM (
  SELECT "membership_id", MIN("scope_id"::text)::uuid AS dept
  FROM "membership_role_grants"
  WHERE "scope_type" = 'department' AND "revoked_at" IS NULL AND "scope_id" IS NOT NULL
  GROUP BY "membership_id"
  HAVING COUNT(DISTINCT "scope_id") = 1
) g
WHERE m."id" = g."membership_id" AND m."department_id" IS NULL;
