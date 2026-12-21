-- MCP server + Plan Assistant: an audit row records how the action arrived. Expand-only: two new columns with a
-- constant default (metadata-only in PostgreSQL 11+, no table rewrite), existing rows read as 'ui'. The previous
-- release keeps working (it never writes the columns). No policy or grant changes (table-level grants cover them).
ALTER TABLE "audit_logs"
  ADD COLUMN IF NOT EXISTS "channel" text NOT NULL DEFAULT 'ui',
  ADD COLUMN IF NOT EXISTS "client_name" text;

ALTER TABLE "audit_logs"
  ADD CONSTRAINT "audit_logs_channel" CHECK ("channel" IN ('ui', 'mcp', 'assistant')) NOT VALID,
  ADD CONSTRAINT "audit_logs_client_name_length" CHECK ("client_name" IS NULL OR length("client_name") <= 60) NOT VALID;

-- Rollback (manual, after the images were rolled back):
--   ALTER TABLE audit_logs DROP CONSTRAINT IF EXISTS audit_logs_channel, DROP CONSTRAINT IF EXISTS audit_logs_client_name_length,
--     DROP COLUMN IF EXISTS client_name, DROP COLUMN IF EXISTS channel;
