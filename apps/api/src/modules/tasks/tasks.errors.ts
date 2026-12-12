import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { ORG_ERROR, conflict, unprocessable } from '../organizations/errors.js';

/** Machine-readable codes added by the tasks API (part of the contract). */
export const TASK_ERROR = {
  PARENT_CYCLE: 'TASK_PARENT_CYCLE',
  CUSTOM_FIELD_KEY_TAKEN: 'CUSTOM_FIELD_KEY_TAKEN',
  CUSTOM_FIELD_LIMIT: 'CUSTOM_FIELD_LIMIT',
  CHECKLIST_FULL: 'CHECKLIST_FULL',
} as const;

export const parentCycle = (): UnprocessableEntityException =>
  unprocessable(
    TASK_ERROR.PARENT_CYCLE,
    'A task cannot become a descendant of itself: the parent would create a cycle',
    { field: 'parentId' },
  );

export const referenceInvalid = (field: string, message: string): UnprocessableEntityException =>
  unprocessable(ORG_ERROR.REFERENCE_INVALID, message, { field });

export const invalidFields = (fields: Record<string, string[]>): UnprocessableEntityException =>
  unprocessable(ORG_ERROR.VALIDATION_FAILED, 'The request is not valid', { fields });

export const customFieldKeyTaken = (key: string): ConflictException =>
  conflict(TASK_ERROR.CUSTOM_FIELD_KEY_TAKEN, `A custom field with the key ${key} already exists`, {
    key,
  });

export const customFieldLimit = (): UnprocessableEntityException =>
  unprocessable(TASK_ERROR.CUSTOM_FIELD_LIMIT, 'A project can have at most 50 custom fields');

export const checklistFull = (): UnprocessableEntityException =>
  unprocessable(TASK_ERROR.CHECKLIST_FULL, 'A task checklist can hold at most 100 items');

/** The text a database error carries (Prisma wraps the driver message; the trigger's tag is in there somewhere). */
function errorText(e: unknown): string {
  const err = e as { message?: unknown; meta?: unknown; cause?: unknown } | null;
  return [
    String(err?.message ?? ''),
    JSON.stringify(err?.meta ?? ''),
    JSON.stringify(err?.cause ?? ''),
    String((err?.cause as { message?: unknown } | undefined)?.message ?? ''),
  ].join(' ');
}

/** The task guard trigger raises these tagged errors when a write races the API's own pre-checks. */
export function taskGuardViolation(
  e: unknown,
): 'cycle' | 'parent_missing' | 'phase_mismatch' | null {
  const text = errorText(e);
  if (/task_parent_cycle/.test(text)) return 'cycle';
  if (/task_parent_missing/.test(text)) return 'parent_missing';
  if (/task_phase_project_mismatch/.test(text)) return 'phase_mismatch';
  return null;
}
