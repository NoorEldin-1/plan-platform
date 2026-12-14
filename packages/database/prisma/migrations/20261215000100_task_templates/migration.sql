-- Task templates and recurring tasks.
--  * task_templates: a named task blueprint of one project; it may also carry a recurrence (the rule, the local time
--    zone and the next occurrence).
--  * task_template_occurrences: one row per generated (or skipped) occurrence. The unique (template, occurrence key)
--    pair is what keeps a retried or concurrent worker from creating a second task for the same occurrence.
-- The worker materialises tasks through plan_generate_recurring_task() only: it gets no table privileges at all.

CREATE TABLE "task_templates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "blueprint" JSONB NOT NULL,
    "recurrence_rule" JSONB,
    "recurrence_time_zone" TEXT,
    "recurrence_enabled" BOOLEAN NOT NULL DEFAULT false,
    "next_occurrence_at" TIMESTAMPTZ(3),
    "last_generated_at" TIMESTAMPTZ(3),
    "recurrence_by_membership_id" UUID,
    "created_by_membership_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_templates_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "task_template_occurrences" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "occurrence_key" TEXT NOT NULL,
    "scheduled_for" TIMESTAMPTZ(3) NOT NULL,
    "outcome" TEXT NOT NULL,
    "reason" TEXT,
    "task_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_template_occurrences_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "task_templates_organization_id_id_key" ON "task_templates"("organization_id", "id");
CREATE INDEX "task_templates_organization_id_project_id_idx" ON "task_templates"("organization_id", "project_id");
-- A project keeps one live template per name (case-insensitive).
CREATE UNIQUE INDEX "task_templates_live_name_key" ON "task_templates"("organization_id", "project_id", lower("name")) WHERE "archived_at" IS NULL;
-- Discovery by the worker: only enabled, live recurrences, ordered by when they are due.
CREATE INDEX "task_templates_due_idx" ON "task_templates"("next_occurrence_at") WHERE "recurrence_enabled" AND "archived_at" IS NULL;

CREATE UNIQUE INDEX "task_template_occurrences_organization_id_id_key" ON "task_template_occurrences"("organization_id", "id");
CREATE UNIQUE INDEX "task_template_occurrences_key" ON "task_template_occurrences"("organization_id", "template_id", "occurrence_key");
CREATE INDEX "task_template_occurrences_template_idx" ON "task_template_occurrences"("organization_id", "template_id", "scheduled_for" DESC);

ALTER TABLE "task_templates" ADD CONSTRAINT "task_templates_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "task_templates" ADD CONSTRAINT "task_templates_project_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "task_templates" ADD CONSTRAINT "task_templates_creator_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "task_templates" ADD CONSTRAINT "task_templates_recurrence_by_fkey" FOREIGN KEY ("organization_id", "recurrence_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "task_template_occurrences" ADD CONSTRAINT "task_template_occurrences_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "task_template_occurrences" ADD CONSTRAINT "task_template_occurrences_template_fkey" FOREIGN KEY ("organization_id", "template_id") REFERENCES "task_templates"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "task_template_occurrences" ADD CONSTRAINT "task_template_occurrences_task_fkey" FOREIGN KEY ("organization_id", "task_id") REFERENCES "tasks"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "task_templates"
  ADD CONSTRAINT "task_templates_name_not_blank" CHECK (length(btrim("name")) > 0 AND length("name") <= 120),
  ADD CONSTRAINT "task_templates_blueprint_object" CHECK (jsonb_typeof("blueprint") = 'object' AND pg_column_size("blueprint") <= 32768),
  ADD CONSTRAINT "task_templates_version_positive" CHECK ("version" >= 1),
  ADD CONSTRAINT "task_templates_recurrence_shape" CHECK (
    ("recurrence_rule" IS NULL) = ("recurrence_time_zone" IS NULL)
    AND ("recurrence_rule" IS NULL OR jsonb_typeof("recurrence_rule") = 'object')
    AND (NOT "recurrence_enabled" OR ("recurrence_rule" IS NOT NULL AND "next_occurrence_at" IS NOT NULL AND "recurrence_by_membership_id" IS NOT NULL))
    AND ("recurrence_enabled" OR "next_occurrence_at" IS NULL)
  );

ALTER TABLE "task_template_occurrences"
  ADD CONSTRAINT "task_template_occurrences_key_shape" CHECK ("occurrence_key" ~ '^\d{4}-\d{2}-\d{2}$'),
  ADD CONSTRAINT "task_template_occurrences_outcome_known" CHECK ("outcome" IN ('created', 'skipped')),
  ADD CONSTRAINT "task_template_occurrences_created_has_task" CHECK (("outcome" = 'created') = ("task_id" IS NOT NULL));

-- An archived project is read-only: templates (and their schedule) follow it.
CREATE TRIGGER "task_templates_project_writable" BEFORE INSERT OR UPDATE OR DELETE ON "task_templates"
  FOR EACH ROW EXECUTE FUNCTION "plan_project_children_writable"();

-- Tenant isolation ---------------------------------------------------------------------------------------------------
ALTER TABLE "task_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "task_templates" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "task_templates"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

ALTER TABLE "task_template_occurrences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "task_template_occurrences" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "task_template_occurrences"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Cross-tenant discovery of due recurrences (worker only), same mechanism as the automation timers.
CREATE POLICY task_recurrence_scan ON "task_templates"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.task_recurrence_scan', true) = 'on');

-- Grants: explicit, nothing by default. Templates are never hard-deleted (archived instead); occurrences are written by
-- the generation function only.
REVOKE ALL ON "task_templates", "task_template_occurrences" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE ON "task_templates" TO plan_app;
GRANT SELECT ON "task_template_occurrences" TO plan_app;

-- Which recurrences are due, with what the runner needs to compute the occurrence keys (the worker has no table
-- privileges, so this is its only read of a template). Projects that no longer take new work (archived, delivered)
-- are left alone until they are restored.
CREATE FUNCTION "plan_task_recurrence_due"(p_now timestamptz, p_limit integer)
  RETURNS TABLE (
    "organization_id" uuid,
    "template_id" uuid,
    "recurrence_rule" jsonb,
    "recurrence_time_zone" text,
    "next_occurrence_at" timestamptz
  )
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
  PERFORM set_config('app.task_recurrence_scan', 'on', true);
  PERFORM set_config('app.task_recurrence_scan_projects', 'on', true);
  RETURN QUERY
  SELECT t."organization_id", t."id", t."recurrence_rule", t."recurrence_time_zone", t."next_occurrence_at"
    FROM public."task_templates" t
   WHERE t."recurrence_enabled" AND t."archived_at" IS NULL AND t."next_occurrence_at" <= p_now
     AND EXISTS (
       SELECT 1 FROM public."projects" p
        WHERE p."organization_id" = t."organization_id" AND p."id" = t."project_id"
          AND p."status" IN ('draft', 'active', 'on_hold')
     )
   ORDER BY t."next_occurrence_at", t."id"
   LIMIT p_limit;
  PERFORM set_config('app.task_recurrence_scan', 'off', true);
  PERFORM set_config('app.task_recurrence_scan_projects', 'off', true);
END
$$;
REVOKE ALL ON FUNCTION "plan_task_recurrence_due"(timestamptz, integer) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_task_recurrence_due"(timestamptz, integer) TO plan_worker;

-- The discovery query joins projects: let the owner role read project rows during the scan only.
CREATE POLICY task_recurrence_scan_projects ON "projects"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.task_recurrence_scan_projects', true) = 'on');

-- Materialises ONE occurrence of ONE template, atomically and idempotently, inside the tenant the caller works in.
--   p_scheduled  the template's next_occurrence_at the caller read (a second runner finds it already advanced: 'stale')
--   p_key        the local date of that occurrence (the occurrence key)
--   p_next       the following occurrence (NULL: the series ended)
--   p_skip       record the occurrence as skipped (missed for too long) instead of creating a task
-- Returns 'created', 'skipped', 'duplicate' (the occurrence already exists), 'stale' or 'paused'.
CREATE FUNCTION "plan_generate_recurring_task"(
  p_organization_id uuid,
  p_template_id uuid,
  p_scheduled timestamptz,
  p_key text,
  p_next timestamptz,
  p_skip boolean
) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.org_id', true), '')::uuid;
  t record;
  v_status text;
  v_project_code text;
  v_runner_user uuid;
  v_runner_email text;
  v_runner_locale text;
  v_occurrence uuid;
  v_task uuid;
  v_number integer;
  v_bp jsonb;
  v_assignees uuid[];
  v_recipients jsonb;
  v_org_name text;
  v_result text;
BEGIN
  IF v_tenant IS NULL OR v_tenant IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'tenant context does not match the organization' USING ERRCODE = '42501';
  END IF;
  IF p_key !~ '^\d{4}-\d{2}-\d{2}$' THEN
    RAISE EXCEPTION 'p_key must be a local date' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO t FROM public."task_templates"
   WHERE "organization_id" = p_organization_id AND "id" = p_template_id FOR UPDATE;
  IF NOT FOUND OR NOT t."recurrence_enabled" OR t."archived_at" IS NOT NULL
     OR t."next_occurrence_at" IS DISTINCT FROM p_scheduled THEN
    RETURN 'stale';
  END IF;

  SELECT p."status"::text, p."code" INTO v_status, v_project_code FROM public."projects" p
   WHERE p."organization_id" = p_organization_id AND p."id" = t."project_id";
  IF v_status IS NULL OR v_status NOT IN ('draft', 'active', 'on_hold') THEN
    RETURN 'paused';
  END IF;

  -- The task is created on behalf of whoever set the recurrence up, for as long as they are an active member of
  -- the project. Otherwise the series pauses (and says so in the audit log) instead of acting without a person.
  SELECT u."id", u."email", u."locale" INTO v_runner_user, v_runner_email, v_runner_locale
    FROM public."memberships" m
    JOIN public."users" u ON u."id" = m."user_id"
    JOIN public."project_members" pm
      ON pm."organization_id" = m."organization_id" AND pm."membership_id" = m."id" AND pm."project_id" = t."project_id"
   WHERE m."organization_id" = p_organization_id AND m."id" = t."recurrence_by_membership_id" AND m."status" = 'active';
  IF v_runner_user IS NULL THEN
    UPDATE public."task_templates" SET "recurrence_enabled" = false, "next_occurrence_at" = NULL, "updated_at" = now()
     WHERE "organization_id" = p_organization_id AND "id" = p_template_id;
    INSERT INTO public."audit_logs" ("organization_id", "actor_user_id", "operation", "resource_type", "resource_id", "summary", "outcome")
    VALUES (p_organization_id, NULL, 'task_template.recurrence_pause', 'task_template', p_template_id,
            jsonb_build_object('reason', 'owner_inactive', 'occurrence', p_key), 'success');
    RETURN 'paused';
  END IF;

  INSERT INTO public."task_template_occurrences" ("organization_id", "template_id", "occurrence_key", "scheduled_for", "outcome", "reason")
  VALUES (p_organization_id, p_template_id, p_key, p_scheduled, 'skipped', CASE WHEN p_skip THEN 'missed' ELSE NULL END)
  ON CONFLICT ("organization_id", "template_id", "occurrence_key") DO NOTHING
  RETURNING "id" INTO v_occurrence;

  IF v_occurrence IS NULL THEN
    v_result := 'duplicate';
  ELSIF p_skip THEN
    v_result := 'skipped';
  ELSE
    v_bp := t."blueprint";
    INSERT INTO public."project_task_counters" ("organization_id", "project_id", "last_number")
    VALUES (p_organization_id, t."project_id", 1)
    ON CONFLICT ("organization_id", "project_id")
    DO UPDATE SET "last_number" = "project_task_counters"."last_number" + 1
    RETURNING "last_number" INTO v_number;

    INSERT INTO public."tasks" (
      "organization_id", "project_id", "number", "code", "title", "description", "status", "priority",
      "due_date", "estimate_minutes", "acceptance_criteria", "tags", "created_by_membership_id", "updated_by_membership_id"
    ) VALUES (
      p_organization_id, t."project_id", v_number, v_project_code || '-' || v_number,
      v_bp ->> 'title', v_bp ->> 'description',
      COALESCE(v_bp ->> 'status', 'backlog')::"task_status", COALESCE(v_bp ->> 'priority', 'normal')::"task_priority",
      CASE WHEN v_bp ? 'dueOffsetDays' THEN p_key::date + (v_bp ->> 'dueOffsetDays')::integer END,
      (v_bp ->> 'estimateMinutes')::integer,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id', gen_random_uuid()::text, 'text', c, 'done', false))
                  FROM jsonb_array_elements_text(v_bp -> 'acceptanceCriteria') c), '[]'::jsonb),
      ARRAY(SELECT jsonb_array_elements_text(v_bp -> 'tags')),
      t."recurrence_by_membership_id", t."recurrence_by_membership_id"
    ) RETURNING "id" INTO v_task;

    INSERT INTO public."task_checklist_items" ("organization_id", "project_id", "task_id", "position", "text")
    SELECT p_organization_id, t."project_id", v_task, (c.ord - 1)::integer, c.item
      FROM jsonb_array_elements_text(v_bp -> 'checklist') WITH ORDINALITY AS c(item, ord);

    -- Only people who are still active members of the project are assigned.
    SELECT COALESCE(array_agg(pm."membership_id"), ARRAY[]::uuid[]) INTO v_assignees
      FROM public."project_members" pm
      JOIN public."memberships" m ON m."organization_id" = pm."organization_id" AND m."id" = pm."membership_id"
     WHERE pm."organization_id" = p_organization_id AND pm."project_id" = t."project_id" AND m."status" = 'active'
       AND pm."membership_id"::text IN (SELECT jsonb_array_elements_text(COALESCE(v_bp -> 'assigneeMembershipIds', '[]'::jsonb)));
    INSERT INTO public."task_assignees" ("organization_id", "project_id", "task_id", "membership_id", "assigned_by_membership_id")
    SELECT p_organization_id, t."project_id", v_task, a, t."recurrence_by_membership_id" FROM unnest(v_assignees) AS a;

    UPDATE public."task_template_occurrences"
       SET "outcome" = 'created', "task_id" = v_task
     WHERE "id" = v_occurrence;

    INSERT INTO public."audit_logs" ("organization_id", "actor_user_id", "operation", "resource_type", "resource_id", "summary", "outcome")
    VALUES (p_organization_id, NULL, 'task.recurring_create', 'task', v_task,
            jsonb_build_object('templateId', p_template_id, 'occurrence', p_key, 'projectId', t."project_id",
                               'code', v_project_code || '-' || v_number, 'assignees', to_jsonb(v_assignees)),
            'success');
    INSERT INTO public."outbox_events" ("organization_id", "event_type", "resource_id", "payload")
    VALUES (p_organization_id, 'task.created', v_task,
            jsonb_build_object('taskId', v_task, 'projectId', t."project_id", 'code', v_project_code || '-' || v_number,
                               'templateId', p_template_id, 'occurrence', p_key));

    -- Tell the assignees (the same payload NotificationsService.notify raises for a manual assignment).
    SELECT COALESCE(jsonb_agg(jsonb_build_object('userId', u."id", 'email', u."email",
                                                 'locale', CASE WHEN u."locale" = 'ar' THEN 'ar' ELSE 'en' END)), '[]'::jsonb)
      INTO v_recipients
      FROM unnest(v_assignees) AS a
      JOIN public."memberships" m ON m."organization_id" = p_organization_id AND m."id" = a
      JOIN public."users" u ON u."id" = m."user_id";
    IF jsonb_array_length(v_recipients) > 0 THEN
      SELECT o."name" INTO v_org_name FROM public."organizations" o WHERE o."id" = p_organization_id;
      INSERT INTO public."outbox_events" ("organization_id", "event_type", "resource_id", "payload")
      VALUES (p_organization_id, 'notification.requested', v_task, jsonb_strip_nulls(jsonb_build_object(
        'version', 1, 'eventType', 'task.assigned', 'category', 'task',
        'title', jsonb_build_object('en', 'You were assigned ' || v_project_code || '-' || v_number,
                                    'ar', 'تم تكليفك بالمهمة ' || v_project_code || '-' || v_number),
        'body', jsonb_build_object('en', left(v_bp ->> 'title', 190)),
        'link', '/tasks/' || v_task,
        'resource', jsonb_build_object('type', 'task', 'id', v_task),
        'data', jsonb_build_object('taskId', v_task, 'projectId', t."project_id", 'code', v_project_code || '-' || v_number),
        'dedupKey', 'task:' || v_task || ':assigned:recurring',
        'organizationName', v_org_name,
        'recipients', v_recipients)));
    END IF;
    v_result := 'created';
  END IF;

  UPDATE public."task_templates"
     SET "next_occurrence_at" = p_next,
         "recurrence_enabled" = (p_next IS NOT NULL),
         "last_generated_at" = CASE WHEN v_result = 'created' THEN now() ELSE "last_generated_at" END,
         "updated_at" = now()
   WHERE "organization_id" = p_organization_id AND "id" = p_template_id;
  RETURN v_result;
END
$$;
REVOKE ALL ON FUNCTION "plan_generate_recurring_task"(uuid, uuid, timestamptz, text, timestamptz, boolean) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_generate_recurring_task"(uuid, uuid, timestamptz, text, timestamptz, boolean) TO plan_worker;
