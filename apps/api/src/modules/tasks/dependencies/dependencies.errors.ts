import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { ORG_ERROR, conflict, unprocessable } from '../../organizations/errors.js';

/** Machine-readable codes added by the dependencies API (part of the contract). */
export const DEPENDENCY_ERROR = {
  SELF: 'TASK_DEPENDENCY_SELF',
  CYCLE: 'TASK_DEPENDENCY_CYCLE',
  EXISTS: 'TASK_DEPENDENCY_EXISTS',
} as const;

export const dependencySelf = (): UnprocessableEntityException =>
  unprocessable(DEPENDENCY_ERROR.SELF, 'A task cannot depend on itself', {
    field: 'predecessorId',
  });

/** `path` lists the tasks that close the cycle: predecessor, successor, ..., predecessor. */
export const dependencyCycle = (
  path: readonly { id: string; code: string }[],
): UnprocessableEntityException =>
  unprocessable(DEPENDENCY_ERROR.CYCLE, 'The link would create a dependency cycle', {
    field: 'predecessorId',
    path,
  });

export const dependencyExists = (): ConflictException =>
  conflict(DEPENDENCY_ERROR.EXISTS, 'This dependency already exists');

/** Not found, other organization, other project, deleted: one answer for all, so it is no existence oracle. */
export const predecessorInvalid = (): UnprocessableEntityException =>
  unprocessable(
    ORG_ERROR.REFERENCE_INVALID,
    'The predecessor must be an existing task of the same project',
    { field: 'predecessorId' },
  );

function errorText(e: unknown): string {
  const err = e as { message?: unknown; meta?: unknown; cause?: unknown } | null;
  return [
    String(err?.message ?? ''),
    JSON.stringify(err?.meta ?? ''),
    JSON.stringify(err?.cause ?? ''),
    String((err?.cause as { message?: unknown } | undefined)?.message ?? ''),
  ].join(' ');
}

/** The dependency guard trigger's tagged errors (they only surface when a write races the API's own checks). */
export function dependencyGuardViolation(e: unknown): 'self' | 'cycle' | 'deleted' | null {
  const text = errorText(e);
  if (/task_dependency_self/.test(text)) return 'self';
  if (/task_dependency_cycle/.test(text)) return 'cycle';
  if (/task_dependency_task_deleted/.test(text)) return 'deleted';
  return null;
}

/** Postgres unique violation on the pair index (two identical concurrent requests). */
export function isPairViolation(e: unknown): boolean {
  const text = errorText(e);
  return (
    /task_dependencies_pair_key/.test(text) ||
    (/P2002|23505/.test(text) && /predecessor/.test(text))
  );
}
