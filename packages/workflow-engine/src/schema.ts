import { z } from 'zod';
import { EngineError, ENGINE_ERROR } from './errors.js';
import type { Condition, ExceptionOwnerSpec, TemplateDefinition } from './types.js';

const UUID = z.guid();
const KEY = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'must be lowercase letters, digits, _ or -');
const ROLE_KEY = z.string().min(1).max(100);

const personSpec = z.strictObject({ type: z.literal('person'), membershipId: UUID });
const roleSpec = z.strictObject({ type: z.literal('role'), roleKey: ROLE_KEY });
const reportingLineSpec = z.strictObject({
  type: z.literal('reporting_line'),
  level: z.number().int().min(1).max(10),
});
const departmentManagerSpec = z.strictObject({ type: z.literal('department_manager') });
const requestListSpec = z.strictObject({
  type: z.literal('request_list'),
  field: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/, 'must be a plain data field name'),
});

export const approverSpecSchema = z.discriminatedUnion('type', [
  personSpec,
  roleSpec,
  reportingLineSpec,
  departmentManagerSpec,
  requestListSpec,
]);
export const exceptionOwnerSchema = z.discriminatedUnion('type', [personSpec, roleSpec]);

const conditionValue = z.union([
  z.string().max(500),
  z.number().refine(Number.isFinite, 'must be finite'),
  z.boolean(),
  z.null(),
  z.array(z.union([z.string().max(500), z.number().refine(Number.isFinite)])).max(100),
]);

const leafSchema = z.strictObject({
  field: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/, 'must be a dot path'),
  op: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'nin', 'exists']),
  value: conditionValue.optional(),
});

export const conditionSchema: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    leafSchema as unknown as z.ZodType<Condition>,
    z.strictObject({ all: z.array(conditionSchema).min(1).max(20) }),
    z.strictObject({ any: z.array(conditionSchema).min(1).max(20) }),
    z.strictObject({ not: conditionSchema }),
  ]),
);

const ruleSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('all') }),
  z.strictObject({ mode: z.literal('any') }),
  z.strictObject({ mode: z.literal('quorum'), required: z.number().int().min(1).max(50) }),
]);

const escalationSchema = z.strictObject({
  remindAfterHours: z.number().int().min(1).max(8760).optional(),
  escalateAfterHours: z.number().int().min(1).max(8760).optional(),
  escalateTo: exceptionOwnerSchema.optional(),
});

const stepSchema = z.strictObject({
  key: KEY,
  name: z.string().trim().min(1).max(200),
  approvers: z.array(approverSpecSchema).min(1).max(50),
  rule: ruleSchema.default({ mode: 'all' }),
  condition: conditionSchema.optional(),
  dueInHours: z.number().int().min(1).max(8760).optional(),
  escalation: escalationSchema.optional(),
});

export const templateDefinitionSchema = z.strictObject({
  steps: z.array(stepSchema).min(1).max(20),
  exceptionOwner: exceptionOwnerSchema,
  separationOfDuties: z.boolean().default(true),
});

const MAX_CONDITION_DEPTH = 5;

function conditionDepth(c: Condition): number {
  if ('field' in c) return 1;
  if ('all' in c) return 1 + Math.max(...c.all.map(conditionDepth));
  if ('any' in c) return 1 + Math.max(...c.any.map(conditionDepth));
  return 1 + conditionDepth(c.not);
}

/** Cross-field rules a plain schema cannot express. Returns human readable problems. */
function semanticProblems(def: TemplateDefinition): string[] {
  const problems: string[] = [];
  const keys = new Set<string>();
  def.steps.forEach((step, i) => {
    const at = `steps[${i}]`;
    if (keys.has(step.key)) problems.push(`${at}: duplicate step key "${step.key}"`);
    keys.add(step.key);

    if (step.rule.mode === 'quorum') {
      const allPersons = step.approvers.every((a) => a.type === 'person');
      if (allPersons && step.rule.required > step.approvers.length) {
        problems.push(
          `${at}: quorum ${step.rule.required} exceeds the ${step.approvers.length} named approvers`,
        );
      }
    }
    const esc = step.escalation;
    if (esc) {
      if (esc.escalateAfterHours !== undefined && !esc.escalateTo)
        problems.push(`${at}: escalateAfterHours requires escalateTo`);
      if (esc.escalateTo && esc.escalateAfterHours === undefined)
        problems.push(`${at}: escalateTo requires escalateAfterHours`);
      if (esc.remindAfterHours === undefined && esc.escalateAfterHours === undefined)
        problems.push(`${at}: escalation needs remindAfterHours and/or escalateAfterHours`);
      if (
        esc.remindAfterHours !== undefined &&
        esc.escalateAfterHours !== undefined &&
        esc.remindAfterHours > esc.escalateAfterHours
      )
        problems.push(`${at}: the reminder must not come after the escalation`);
    }
    if (step.condition && conditionDepth(step.condition) > MAX_CONDITION_DEPTH)
      problems.push(`${at}: condition is nested deeper than ${MAX_CONDITION_DEPTH} levels`);
  });
  return problems;
}

/** Parses and validates untrusted template JSON. Throws EngineError(INVALID_TEMPLATE) with every problem. */
export function parseTemplateDefinition(input: unknown): TemplateDefinition {
  const parsed = templateDefinitionSchema.safeParse(input);
  if (!parsed.success) {
    const fields: Record<string, string[]> = {};
    for (const issue of parsed.error.issues) {
      (fields[issue.path.join('.') || '_'] ??= []).push(issue.message);
    }
    throw new EngineError(ENGINE_ERROR.INVALID_TEMPLATE, 'The template definition is not valid', {
      fields,
    });
  }
  const def = parsed.data as TemplateDefinition;
  const problems = semanticProblems(def);
  if (problems.length > 0) {
    throw new EngineError(ENGINE_ERROR.INVALID_TEMPLATE, 'The template definition is not valid', {
      problems,
    });
  }
  return def;
}

export type { ExceptionOwnerSpec };
