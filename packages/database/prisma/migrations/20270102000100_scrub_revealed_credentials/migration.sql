-- Stored test-account secrets must not live in the assistant's history. Until now a secret that was revealed, created
-- or changed through the assistant stayed in clear in the prepared action, the conversation and the recorded prompt.
-- This removes those values; the conversations, the actions and the usage counters stay.
--
-- Every table here has FORCE row level security, which binds the owner too: these policies are open to the migrator
-- only while this transaction has raised its flag, and they are dropped again below.
CREATE POLICY credential_scrub ON "ai_pending_actions" AS PERMISSIVE FOR ALL TO plan_migrator
  USING (current_setting('app.credential_scrub', true) = 'on');
CREATE POLICY credential_scrub ON "ai_conversation_messages" AS PERMISSIVE FOR ALL TO plan_migrator
  USING (current_setting('app.credential_scrub', true) = 'on');
CREATE POLICY credential_scrub ON "ai_conversations" AS PERMISSIVE FOR SELECT TO plan_migrator
  USING (current_setting('app.credential_scrub', true) = 'on');
CREATE POLICY credential_scrub ON "ai_usage" AS PERMISSIVE FOR ALL TO plan_migrator
  USING (current_setting('app.credential_scrub', true) = 'on');

DO $$
DECLARE
  tools CONSTANT text[] := ARRAY['reveal_environment_credential', 'create_environment_credential', 'update_environment_credential'];
  hidden CONSTANT text := '[hidden]';
  affected uuid[];
  s record;
BEGIN
  PERFORM set_config('app.credential_scrub', 'on', true);

  -- Conversations that prepared one of these actions, or only tried to (the arguments are in the tool call then).
  SELECT COALESCE(array_agg(DISTINCT x."conversation_id"), '{}') INTO affected FROM (
    SELECT a."conversation_id" FROM "ai_pending_actions" a WHERE a."tool" = ANY (tools)
    UNION ALL
    SELECT m."conversation_id" FROM "ai_conversation_messages" m
     WHERE m."tool_name" = ANY (tools)
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(
                     CASE jsonb_typeof(m."content"->'toolCalls') WHEN 'array' THEN m."content"->'toolCalls' ELSE '[]' END) c
                    WHERE c->>'name' = ANY (tools) OR c->'arguments'->>'name' = ANY (tools))
  ) x;

  -- 1. The value itself, wherever somebody or the model repeated it in the same conversation.
  FOR s IN
    SELECT DISTINCT a."conversation_id", v.secret
      FROM "ai_pending_actions" a
      CROSS JOIN LATERAL (VALUES (a."args"->>'secret'), (a."result"->'data'->>'secret')) v(secret)
     WHERE a."tool" = ANY (tools) AND v.secret <> ''
  LOOP
    UPDATE "ai_conversation_messages" m
       SET "content" = jsonb_set(m."content", '{text}', to_jsonb(replace(m."content"->>'text', s.secret, hidden)))
     WHERE m."conversation_id" = s."conversation_id"
       AND jsonb_typeof(m."content"->'text') = 'string'
       AND strpos(m."content"->>'text', s.secret) > 0;
  END LOOP;

  -- 2. What these tools left behind: the outcome note with the raw result, and the arguments of the calls.
  UPDATE "ai_conversation_messages" m
     SET "content" = jsonb_set(m."content", '{text}', to_jsonb('Action ' || m."tool_name" || ' (details removed).'))
   WHERE m."tool_name" = ANY (tools) AND m."content"->>'kind' = 'action';
  UPDATE "ai_conversation_messages" m
     SET "content" = jsonb_set(m."content", '{toolCalls}', (
           SELECT jsonb_agg(CASE
                    WHEN c.value->>'name' = ANY (tools)
                      THEN jsonb_set(c.value, '{arguments}', (c.value->'arguments') - 'secret')
                    WHEN c.value->'arguments'->>'name' = ANY (tools)
                      THEN c.value #- '{arguments,args,secret}'
                    ELSE c.value END ORDER BY c.ordinality)
             FROM jsonb_array_elements(m."content"->'toolCalls') WITH ORDINALITY c(value, ordinality)))
   WHERE m."conversation_id" = ANY (affected)
     AND jsonb_typeof(m."content"->'toolCalls') = 'array'
     AND jsonb_array_length(m."content"->'toolCalls') > 0;

  -- 3. Recorded prompts and outputs of the assistant while such a conversation was open.
  UPDATE "ai_usage" u
     SET "prompt" = NULL, "output" = NULL, "content_purged_at" = now()
    FROM "ai_conversations" c
   WHERE c."id" = ANY (affected)
     AND u."organization_id" = c."organization_id" AND u."actor_user_id" = c."user_id"
     AND u."purpose" LIKE 'assistant.agent%'
     AND u."created_at" BETWEEN c."created_at" AND c."updated_at" + interval '1 hour'
     AND (u."prompt" IS NOT NULL OR u."output" IS NOT NULL);

  -- 4. The prepared actions.
  UPDATE "ai_pending_actions" a
     SET "result" = NULL, "args" = a."args" - 'secret'
   WHERE a."tool" = ANY (tools);

  PERFORM set_config('app.credential_scrub', 'off', true);
END
$$;

DROP POLICY credential_scrub ON "ai_pending_actions";
DROP POLICY credential_scrub ON "ai_conversation_messages";
DROP POLICY credential_scrub ON "ai_conversations";
DROP POLICY credential_scrub ON "ai_usage";
