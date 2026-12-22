import type { Prisma, Tx } from '@plan/database';
import { BUILTIN_PROCEDURES, BUILTIN_PROCEDURES_VERSION, PROCEDURE_CODES } from '@plan/validation';

const DESCRIPTIONS: Record<(typeof PROCEDURE_CODES)[number], string> = {
  MASTER: 'The master delivery procedure: four phases, fourteen stages, three gates.',
  T1: 'Use when: an LLM, agent or AI decision step.',
  T2: 'Use when: a website, portal or dashboard.',
  T3: 'Use when: an iOS or Android app.',
  T4: 'Use when: systems to connect, MCP or data flows.',
};

const DESCRIPTIONS_AR: Record<(typeof PROCEDURE_CODES)[number], string> = {
  MASTER: 'إجراء التسليم الأساسي: أربع مراحل رئيسية، وأربع عشرة مرحلة، وثلاث بوابات.',
  T1: 'يُستخدم عند: نموذج لغوي أو وكيل أو خطوة قرار بالذكاء الاصطناعي.',
  T2: 'يُستخدم عند: موقع أو بوابة أو لوحة متابعة.',
  T3: 'يُستخدم عند: تطبيق iOS أو Android.',
  T4: 'يُستخدم عند: ربط أنظمة أو MCP أو تدفقات بيانات.',
};

/**
 * Installs the five built-in procedures (MASTER, T1-T4) for one organization, at the current version, and
 * publishes the current version of the ones installed earlier. Idempotent and safe
 * under concurrency: a transaction-scoped advisory lock per organization serializes seeders, and only missing codes
 * are created. `tx` must carry the organization's tenant context. Returns how many templates it created.
 */
export async function seedBuiltinProcedures(tx: Tx, organizationId: string): Promise<number> {
  const existing = await tx.procedureTemplate.findMany({
    where: { organizationId, builtIn: true },
    select: { code: true, latestVersion: true },
  });
  if (
    existing.length >= PROCEDURE_CODES.length &&
    existing.every((t) => t.latestVersion >= BUILTIN_PROCEDURES_VERSION)
  )
    return 0;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`procedures_seed:${organizationId}`}))`;
  const have = new Set(
    (
      await tx.procedureTemplate.findMany({
        where: { organizationId, code: { in: [...PROCEDURE_CODES] } },
        select: { code: true },
      })
    ).map((t) => t.code),
  );
  // Read again under the lock: another request may have upgraded them meanwhile.
  const outdated = await tx.procedureTemplate.findMany({
    where: { organizationId, builtIn: true, latestVersion: { lt: BUILTIN_PROCEDURES_VERSION } },
    select: { id: true, code: true },
  });
  for (const t of outdated) {
    const code = PROCEDURE_CODES.find((c) => c === t.code);
    if (!code) continue;
    await tx.procedureTemplateVersion.create({
      data: {
        organizationId,
        templateId: t.id,
        version: BUILTIN_PROCEDURES_VERSION,
        definition: BUILTIN_PROCEDURES[code].definition as unknown as Prisma.InputJsonValue,
      },
    });
    await tx.procedureTemplate.updateMany({
      where: { organizationId, id: t.id },
      data: {
        latestVersion: BUILTIN_PROCEDURES_VERSION,
        description: DESCRIPTIONS[code],
        descriptionAr: DESCRIPTIONS_AR[code],
      },
    });
  }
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
        latestVersion: BUILTIN_PROCEDURES_VERSION,
      },
    });
    await tx.procedureTemplateVersion.create({
      data: {
        organizationId,
        templateId: template.id,
        version: BUILTIN_PROCEDURES_VERSION,
        definition: b.definition as unknown as Prisma.InputJsonValue,
      },
    });
    created++;
  }
  return created;
}
