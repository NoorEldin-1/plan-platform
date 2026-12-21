-- The backfill in 20261221000200 ran under FORCE ROW LEVEL SECURITY with no tenant set, so it updated no rows.
-- The table owner (plan_migrator) is exempt from RLS only while FORCE is off; this DO block is one statement, so FORCE
-- is off only inside it and no other session ever sees it off.
DO $$
BEGIN
  ALTER TABLE "procedure_templates" NO FORCE ROW LEVEL SECURITY;
  UPDATE "procedure_templates" SET "description_ar" = CASE "description"
    WHEN 'The master delivery procedure: four phases, twelve stages, three gates.' THEN 'إجراء التسليم الأساسي: أربع مراحل رئيسية، واثنتا عشرة مرحلة، وثلاث بوابات.'
    WHEN 'Use when: an LLM, agent or AI decision step.' THEN 'يُستخدم عند: نموذج لغوي أو وكيل أو خطوة قرار بالذكاء الاصطناعي.'
    WHEN 'Use when: a website, portal or dashboard.' THEN 'يُستخدم عند: موقع أو بوابة أو لوحة متابعة.'
    WHEN 'Use when: an iOS or Android app.' THEN 'يُستخدم عند: تطبيق iOS أو Android.'
    WHEN 'Use when: systems to connect, MCP or data flows.' THEN 'يُستخدم عند: ربط أنظمة أو MCP أو تدفقات بيانات.'
    ELSE "description_ar" END
  WHERE "description_ar" = '';
  ALTER TABLE "procedure_templates" FORCE ROW LEVEL SECURITY;
END
$$;
