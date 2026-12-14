-- Manual override of a project's health (on track / at risk / off track). The calculated health stays visible next to
-- it; the override replaces it until it is reset, and always carries who set it, when and why. The history of every
-- change (and every reset) is in the audit log.
ALTER TABLE "projects"
  ADD COLUMN "health_override" text,
  ADD COLUMN "health_override_reason" text,
  ADD COLUMN "health_override_by_membership_id" uuid,
  ADD COLUMN "health_override_at" timestamptz(3);

-- All four are set together or none is: an override without a reason or an actor cannot exist.
ALTER TABLE "projects"
  ADD CONSTRAINT "projects_health_override_value_check"
    CHECK ("health_override" IS NULL OR "health_override" IN ('on_track', 'at_risk', 'off_track')),
  ADD CONSTRAINT "projects_health_override_complete_check"
    CHECK (
      ("health_override" IS NULL
        AND "health_override_reason" IS NULL
        AND "health_override_by_membership_id" IS NULL
        AND "health_override_at" IS NULL)
      OR
      ("health_override" IS NOT NULL
        AND "health_override_reason" IS NOT NULL
        AND length(btrim("health_override_reason")) BETWEEN 1 AND 500
        AND "health_override_by_membership_id" IS NOT NULL
        AND "health_override_at" IS NOT NULL)
    ),
  ADD CONSTRAINT "projects_health_override_by_fkey"
    FOREIGN KEY ("organization_id", "health_override_by_membership_id")
    REFERENCES "memberships" ("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
