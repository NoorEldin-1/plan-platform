import {
  isPlaceholderPath,
  placeholderPaths,
  workflowDefinition,
  type WorkflowDefinition,
} from '@plan/validation';
import type { DefinitionIssue } from '../automation.errors.js';
import type { AutomationAction } from '../actions/types.js';

export interface ActionLookup {
  get(key: string): AutomationAction<unknown> | undefined;
}

export type ValidationResult =
  { ok: true; definition: WorkflowDefinition } | { ok: false; issues: DefinitionIssue[] };

const SAMPLE_ID = '00000000-0000-4000-8000-000000000000';
const WHOLE_REF = /^\{\{\s*[A-Za-z0-9_.]+\s*\}\}$/;
const ANY_REF = /\{\{\s*[A-Za-z0-9_.]+\s*\}\}/g;

function substituteSamples(value: unknown): unknown {
  // Every reference resolves to the sample id; numbers referenced by a placeholder are validated at run time.
  if (typeof value === 'string')
    return WHOLE_REF.test(value) ? SAMPLE_ID : value.replace(ANY_REF, 'x');
  if (Array.isArray(value)) return value.map(substituteSamples);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substituteSamples(v)]));
  return value;
}

/**
 * Full validation of a definition before it can be published: the structural schema, every action known to the
 * registry, every placeholder pointing at an allowed path, and every action input valid against that action's own
 * schema (with placeholders standing in for their run-time values).
 */
export function validateDefinition(raw: unknown, actions: ActionLookup): ValidationResult {
  const parsed = workflowDefinition.safeParse(raw);
  if (!parsed.success)
    return {
      ok: false,
      issues: parsed.error.issues.map((i) => ({
        path: i.path.join('.') || '_',
        message: i.message,
      })),
    };
  const issues: DefinitionIssue[] = [];
  const timed = ['schedule', 'at'].includes(parsed.data.trigger.type);
  parsed.data.actions.forEach((step, i) => {
    const action = actions.get(step.key);
    if (!action) {
      issues.push({ path: `actions.${i}.key`, message: `unsupported action: ${step.key}` });
      return;
    }
    for (const p of placeholderPaths(step.input))
      if (!isPlaceholderPath(p))
        issues.push({ path: `actions.${i}.input`, message: `unsupported reference: ${p}` });
      else if (timed && p.startsWith('trigger.payload.'))
        issues.push({
          path: `actions.${i}.input`,
          message: `a schedule starts without a task or project, so ${p} is always empty`,
        });
    const r = action.inputSchema.safeParse(substituteSamples(step.input));
    if (!r.success)
      for (const issue of r.error.issues) {
        // A numeric field fed by a placeholder is checked at run time (the sample is an id, not a number).
        const fieldPath = issue.path.join('.');
        const source = issue.path.reduce<unknown>(
          (acc, k) =>
            acc && typeof acc === 'object'
              ? (acc as Record<string, unknown>)[k as string]
              : undefined,
          step.input,
        );
        if (typeof source === 'string' && WHOLE_REF.test(source)) continue;
        issues.push({
          path: `actions.${i}.input${fieldPath ? `.${fieldPath}` : ''}`,
          message: issue.message,
        });
      }
  });
  return issues.length ? { ok: false, issues } : { ok: true, definition: parsed.data };
}
