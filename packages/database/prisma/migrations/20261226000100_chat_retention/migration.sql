-- Built-in chat: how long messages are kept. NULL (the default) keeps them for ever; nothing is deleted until an
-- administrator chooses a number of days.
ALTER TABLE "tenant_settings"
  ADD COLUMN "chat_retention_days" INTEGER,
  ADD CONSTRAINT "tenant_settings_chat_retention" CHECK ("chat_retention_days" IS NULL OR "chat_retention_days" BETWEEN 30 AND 3650);

-- ---------------------------------------------------------------------------------------------------------------
-- The purge. The worker may not read or delete a message, and row level security hides private conversations from it.
-- So the whole deletion is one function: it runs as the table owner, sees chat rows only while it has raised a
-- transaction-local flag, works for the one organization of the tenant context, and gives back counts and the ids of
-- the deleted files, never any content. plan_app / plan_worker never match these policies.
-- ---------------------------------------------------------------------------------------------------------------
CREATE POLICY chat_retention_scan ON "tenant_settings" AS PERMISSIVE FOR SELECT TO plan_migrator
  USING (current_setting('app.chat_retention', true) = 'on');
CREATE POLICY chat_retention_scan ON "legal_holds" AS PERMISSIVE FOR SELECT TO plan_migrator
  USING (current_setting('app.chat_retention', true) = 'on');
CREATE POLICY chat_retention_scan ON "chat_channels" AS PERMISSIVE FOR SELECT TO plan_migrator
  USING (current_setting('app.chat_retention', true) = 'on');
CREATE POLICY chat_retention ON "chat_messages" AS PERMISSIVE FOR ALL TO plan_migrator
  USING (current_setting('app.chat_retention', true) = 'on');
CREATE POLICY chat_retention ON "chat_message_revisions" AS PERMISSIVE FOR ALL TO plan_migrator
  USING (current_setting('app.chat_retention', true) = 'on');
CREATE POLICY chat_retention ON "chat_mentions" AS PERMISSIVE FOR ALL TO plan_migrator
  USING (current_setting('app.chat_retention', true) = 'on');
CREATE POLICY chat_retention ON "chat_reactions" AS PERMISSIVE FOR ALL TO plan_migrator
  USING (current_setting('app.chat_retention', true) = 'on');
CREATE POLICY chat_retention ON "chat_task_links" AS PERMISSIVE FOR ALL TO plan_migrator
  USING (current_setting('app.chat_retention', true) = 'on');
CREATE POLICY chat_retention ON "chat_attachments" AS PERMISSIVE FOR ALL TO plan_migrator
  USING (current_setting('app.chat_retention', true) = 'on');
CREATE POLICY chat_retention ON "files" AS PERMISSIVE FOR ALL TO plan_migrator
  USING (current_setting('app.chat_retention', true) = 'on' AND "resource_type" = 'chat_channel');
CREATE POLICY chat_retention ON "notifications" AS PERMISSIVE FOR ALL TO plan_migrator
  USING (current_setting('app.chat_retention', true) = 'on' AND "event_type" IN ('chat.mention', 'chat.thread_reply'));

CREATE POLICY chat_retention ON "outbox_events" AS PERMISSIVE FOR ALL TO plan_migrator
  USING (current_setting('app.chat_retention', true) = 'on' AND "event_type" = 'notification.requested');

-- Organizations that chose a limit and have a message older than it. Ids only.
CREATE FUNCTION "plan_chat_retention_due"(p_now timestamptz, p_limit integer)
  RETURNS TABLE ("organization_id" uuid)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_now IS NULL THEN
    RAISE EXCEPTION 'p_now is required' USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 500' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.chat_retention', 'on', true);
  RETURN QUERY
  SELECT s."organization_id"
    FROM public."tenant_settings" s
   WHERE s."chat_retention_days" IS NOT NULL
     AND EXISTS (SELECT 1 FROM public."chat_messages" m
                  WHERE m."organization_id" = s."organization_id"
                    AND m."created_at" < p_now - make_interval(days => s."chat_retention_days"))
   ORDER BY s."organization_id"
   LIMIT p_limit;
  PERFORM set_config('app.chat_retention', 'off', true);
END
$$;
REVOKE ALL ON FUNCTION "plan_chat_retention_due"(timestamptz, integer) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_chat_retention_due"(timestamptz, integer) TO plan_worker;

-- Deletes up to p_limit conversations (a message with its thread) of the organization of the tenant context. A thread
-- goes as a whole, once its last answer is too old, so no answer is left without its question. Kept while a legal hold
-- covers the project of the channel or anybody who wrote in the thread.
CREATE FUNCTION "plan_chat_retention_purge"(p_org uuid, p_now timestamptz, p_limit integer)
  RETURNS TABLE ("threads" integer, "messages" integer, "file_ids" uuid[])
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_days    integer;
  v_cutoff  timestamptz;
  v_held    uuid[];
  v_roots   uuid[];
  v_ids     uuid[];
  v_files   uuid[];
BEGIN
  IF p_org IS NULL OR p_org IS DISTINCT FROM NULLIF(current_setting('app.org_id', true), '')::uuid THEN
    RAISE EXCEPTION 'organization does not match the tenant context' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL THEN
    RAISE EXCEPTION 'p_now is required' USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 1000' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.chat_retention', 'on', true);

  SELECT s."chat_retention_days" INTO v_days FROM public."tenant_settings" s WHERE s."organization_id" = p_org;
  IF v_days IS NOT NULL THEN
    v_cutoff := p_now - make_interval(days => v_days);
    SELECT COALESCE(array_agg(h."user_id"), '{}') INTO v_held
      FROM public."legal_holds" h
     WHERE h."organization_id" = p_org AND h."status" = 'active' AND h."scope" = 'user';

    SELECT COALESCE(array_agg(x."id"), '{}') INTO v_roots FROM (
      SELECT r."id"
        FROM public."chat_messages" r
        JOIN public."chat_channels" c ON c."organization_id" = r."organization_id" AND c."id" = r."channel_id"
       WHERE r."organization_id" = p_org AND r."parent_id" IS NULL AND r."created_at" < v_cutoff
         AND r."author_user_id" <> ALL (v_held)
         AND NOT EXISTS (SELECT 1 FROM public."legal_holds" h
                          WHERE h."organization_id" = p_org AND h."status" = 'active' AND h."scope" = 'project'
                            AND h."project_id" = c."project_id")
         AND NOT EXISTS (SELECT 1 FROM public."chat_messages" t
                          WHERE t."organization_id" = p_org AND t."parent_id" = r."id"
                            AND (t."created_at" >= v_cutoff OR t."author_user_id" = ANY (v_held)))
       ORDER BY r."created_at"
       LIMIT p_limit
       FOR UPDATE OF r SKIP LOCKED) x;

    SELECT COALESCE(array_agg(m."id"), '{}') INTO v_ids
      FROM public."chat_messages" m
     WHERE m."organization_id" = p_org AND (m."id" = ANY (v_roots) OR m."parent_id" = ANY (v_roots));

    DELETE FROM public."chat_task_links" l WHERE l."organization_id" = p_org AND l."message_id" = ANY (v_ids);
    DELETE FROM public."chat_mentions" n WHERE n."organization_id" = p_org AND n."message_id" = ANY (v_ids);
    DELETE FROM public."chat_reactions" e WHERE e."organization_id" = p_org AND e."message_id" = ANY (v_ids);
    DELETE FROM public."chat_message_revisions" v WHERE v."organization_id" = p_org AND v."message_id" = ANY (v_ids);
    WITH gone AS (
      DELETE FROM public."chat_attachments" a WHERE a."organization_id" = p_org AND a."message_id" = ANY (v_ids)
      RETURNING a."file_id")
    SELECT COALESCE(array_agg(gone."file_id"), '{}') INTO v_files FROM gone;
    DELETE FROM public."files" f WHERE f."organization_id" = p_org AND f."id" = ANY (v_files);
    -- a notification, and the event that made it, quote the beginning of the message
    UPDATE public."notifications" n SET "body" = NULL
     WHERE n."organization_id" = p_org AND n."body" IS NOT NULL
       AND n."event_type" IN ('chat.mention', 'chat.thread_reply')
       AND n."data"->>'messageId' = ANY (v_ids::text[]);
    UPDATE public."outbox_events" o SET "payload" = o."payload" - 'body'
     WHERE o."organization_id" = p_org AND o."event_type" = 'notification.requested'
       AND o."payload"->'data'->>'messageId' = ANY (v_ids::text[]);
    DELETE FROM public."chat_messages" m WHERE m."organization_id" = p_org AND m."parent_id" = ANY (v_roots);
    DELETE FROM public."chat_messages" m WHERE m."organization_id" = p_org AND m."id" = ANY (v_roots);
  END IF;

  PERFORM set_config('app.chat_retention', 'off', true);
  RETURN QUERY SELECT COALESCE(cardinality(v_roots), 0), COALESCE(cardinality(v_ids), 0), COALESCE(v_files, '{}');
END
$$;
REVOKE ALL ON FUNCTION "plan_chat_retention_purge"(uuid, timestamptz, integer) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_chat_retention_purge"(uuid, timestamptz, integer) TO plan_worker;
