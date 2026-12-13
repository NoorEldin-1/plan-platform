-- Task 3.7c: the monthly content plan shows an idea's intended channels and content pillar.
-- Plain attributes of an existing tenant table: RLS, FORCE RLS and the table-level grants of content_ideas apply.
ALTER TABLE "content_ideas"
  ADD COLUMN "channels" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "pillar" TEXT;

ALTER TABLE "content_ideas"
  ADD CONSTRAINT "content_ideas_channels_shape" CHECK (
    cardinality("channels") <= 9
    AND "channels" <@ ARRAY['facebook', 'instagram', 'linkedin', 'tiktok', 'x', 'youtube', 'threads', 'pinterest', 'google_business']::TEXT[]
  ),
  ADD CONSTRAINT "content_ideas_pillar_shape" CHECK ("pillar" IS NULL OR (length(btrim("pillar")) > 0 AND length("pillar") <= 60));
