-- Delivery procedure (v1.2.5): templates carry an Arabic description; backfill the built-in ones (and copies of them).
ALTER TABLE "procedure_templates" ADD COLUMN "description_ar" text NOT NULL DEFAULT '';

UPDATE "procedure_templates" SET "description_ar" = CASE "description"
  WHEN 'The master delivery procedure: four phases, twelve stages, three gates.' THEN 'إجراء التسليم الأساسي: أربع مراحل رئيسية، واثنتا عشرة مرحلة، وثلاث بوابات.'
  WHEN 'Use when: an LLM, agent or AI decision step.' THEN 'يُستخدم عند: نموذج لغوي أو وكيل أو خطوة قرار بالذكاء الاصطناعي.'
  WHEN 'Use when: a website, portal or dashboard.' THEN 'يُستخدم عند: موقع أو بوابة أو لوحة متابعة.'
  WHEN 'Use when: an iOS or Android app.' THEN 'يُستخدم عند: تطبيق iOS أو Android.'
  WHEN 'Use when: systems to connect, MCP or data flows.' THEN 'يُستخدم عند: ربط أنظمة أو MCP أو تدفقات بيانات.'
  ELSE "description_ar" END;
