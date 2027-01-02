-- An organization without any AI budget could spend without end. Policies that set neither a token nor a cost budget
-- get the platform default: 20 USD a month. Administrators can change it in the settings; organizations without a
-- stored policy already follow the default of the application.
--
-- The table has FORCE row level security, which binds the owner too: open to the migrator for this statement only.
CREATE POLICY default_ai_budget ON "ai_policies" AS PERMISSIVE FOR UPDATE TO plan_migrator
  USING (current_setting('app.default_ai_budget', true) = 'on')
  WITH CHECK (current_setting('app.default_ai_budget', true) = 'on');
CREATE POLICY default_ai_budget_read ON "ai_policies" AS PERMISSIVE FOR SELECT TO plan_migrator
  USING (current_setting('app.default_ai_budget', true) = 'on');

DO $$
BEGIN
  PERFORM set_config('app.default_ai_budget', 'on', true);

  UPDATE "ai_policies" SET "monthly_cost_budget_micros" = 20000000
   WHERE "monthly_cost_budget_micros" IS NULL AND "monthly_token_budget" IS NULL;

  PERFORM set_config('app.default_ai_budget', '', true);
END
$$;

DROP POLICY default_ai_budget_read ON "ai_policies";
DROP POLICY default_ai_budget ON "ai_policies";
