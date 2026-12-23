-- Removing a member: the row stays, because tasks, time entries, approvals and history refer to it, but the person has no
-- access any more and is in no list. A removed member is always suspended, so every "active members" rule already
-- excludes them. An accepted invitation brings the same row back.
ALTER TABLE "memberships" ADD COLUMN "removed_at" TIMESTAMPTZ(3);
ALTER TABLE "memberships"
  ADD CONSTRAINT "memberships_removed_is_suspended" CHECK ("removed_at" IS NULL OR "status" = 'suspended');
