import type { Prisma, Tx } from '@plan/database';
import { BUILTIN_PROCEDURES, PROCEDURE_CODES } from '@plan/validation';

const DESCRIPTIONS: Record<(typeof PROCEDURE_CODES)[number], string> = {
  MASTER: 'The master delivery procedure: four phases, twelve stages, three gates.',
  T1: 'Use when: an LLM, agent or AI decision step.',
  T2: 'Use when: a website, portal or dashboard.',
  T3: 'Use when: an iOS or Android app.',
  T4: 'Use when: systems to connect, MCP or data flows.',
};

const DESCRIPTIONS_AR: Record<(typeof PROCEDURE_CODES)[number], string> = {
  MASTER: 'إجراء التسليم الأساسي: أربع مراحل رئيسية، واثنتا عشرة مرحلة، وثلاث بوابات.',
  T1: 'يُستخدم عند: نموذج لغوي أو وكيل أو خطوة قرار بالذكاء الاصطناعي.',
  T2: 'يُستخدم عند: موقع أو بوابة أو لوحة متابعة.',
  T3: 'يُستخدم عند: تطبيق iOS أو Android.',
  T4: 'يُستخدم عند: ربط أنظمة أو MCP أو تدفقات بيانات.',
};

/**
 * Installs the five built-in procedures (MASTER, T1-T4) for one organization, version 1 each. Idempotent and safe
 * under concurrency: a transaction-scoped advisory lock per organization serializes seeders, and only missing codes
 * are created. `tx` must carry the organization's tenant context. Returns how many templates it created.
 */
export async function seedBuiltinProcedures(tx: Tx, organizationId: string): Promise<number> {
  const existing = await tx.procedureTemplate.findMany({
    where: { organizationId, builtIn: true },
    select: { code: true },
  });
  if (existing.length >= PROCEDURE_CODES.length) return 0;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`procedures_seed:${organizationId}`}))`;
  const have = new Set(
    (
      await tx.procedureTemplate.findMany({
        where: { organizationId, code: { in: [...PROCEDURE_CODES] } },
        select: { code: true },
      })
    ).map((t) => t.code),
  );
  let created = 0;
  for (const code of PROCEDURE_CODES) {
    if (have.has(code)) continue;
    const b = BUILTIN_PROCEDURES[code];
    const template = await tx.procedureTemplate.create({
      data: {
        organizationId,
        code,
        name: b.name,
        nameAr: b.nameAr,
        description: DESCRIPTIONS[code],
        descriptionAr: DESCRIPTIONS_AR[code],
        builtIn: true,
        latestVersion: 1,
      },
    });
    await tx.procedureTemplateVersion.create({
      data: {
        organizationId,
        templateId: template.id,
        version: 1,
        definition: b.definition as unknown as Prisma.InputJsonValue,
      },
    });
    created++;
  }
  return created;
}
