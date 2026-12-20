-- Delivery procedure (v1.2): a change request can carry a procedure tailoring (applied when it is approved).
ALTER TABLE "change_requests"
  ADD COLUMN "kind" text NOT NULL DEFAULT 'general',
  ADD COLUMN "payload" jsonb;

ALTER TABLE "change_requests"
  ADD CONSTRAINT "change_requests_kind" CHECK ("kind" IN ('general', 'procedure_tailoring')),
  ADD CONSTRAINT "change_requests_payload_kind" CHECK (("kind" = 'general') = ("payload" IS NULL));
