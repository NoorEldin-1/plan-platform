import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { ORG_ERROR, conflict, unprocessable } from '../organizations/errors.js';

/** Machine-readable codes added by the projects API (part of the contract). */
export const PROJECT_ERROR = {
  CODE_TAKEN: 'PROJECT_CODE_TAKEN',
  ARCHIVED: 'PROJECT_ARCHIVED',
  ILLEGAL_TRANSITION: 'ILLEGAL_TRANSITION',
  GATES_NOT_MET: 'DELIVERY_GATES_NOT_MET',
  OWNER_LOCKED: 'PROJECT_OWNER_LOCKED',
  ALREADY_MEMBER: 'ALREADY_PROJECT_MEMBER',
  NAME_TAKEN: 'TEMPLATE_NAME_TAKEN',
} as const;

export const codeTaken = (code: string): ConflictException =>
  conflict(PROJECT_ERROR.CODE_TAKEN, `The project code ${code} is already used`, { code });

/** Archived projects are read-only: every write is refused until the project is restored. */
export const projectArchived = (): ConflictException =>
  conflict(PROJECT_ERROR.ARCHIVED, 'The project is archived and read-only');

export const illegalTransition = (
  from: string,
  to: string,
  allowed: readonly string[],
): ConflictException =>
  conflict(PROJECT_ERROR.ILLEGAL_TRANSITION, `A ${from} project cannot become ${to}`, {
    from,
    to,
    allowed,
  });

export const gatesNotMet = (blockers: readonly unknown[]): UnprocessableEntityException =>
  unprocessable(PROJECT_ERROR.GATES_NOT_MET, 'The delivery gates are not met', { blockers });

export const ownerLocked = (): ConflictException =>
  conflict(
    PROJECT_ERROR.OWNER_LOCKED,
    'The project owner is always a manager and cannot be removed',
  );

export const alreadyMember = (): ConflictException =>
  conflict(PROJECT_ERROR.ALREADY_MEMBER, 'That person is already a member of the project');

export const templateNameTaken = (): ConflictException =>
  conflict(PROJECT_ERROR.NAME_TAKEN, 'A template with that name already exists');

/** 422 for a body reference (owner, department, phase ...) that does not exist in this organization. */
export const referenceInvalid = (field: string, message: string): UnprocessableEntityException =>
  unprocessable(ORG_ERROR.REFERENCE_INVALID, message, { field });

export const invalidField = (field: string, message: string): UnprocessableEntityException =>
  unprocessable(ORG_ERROR.VALIDATION_FAILED, 'The request is not valid', {
    fields: { [field]: [message] },
  });

const isUnique = (e: unknown): boolean =>
  (e as { code?: unknown } | null)?.code === 'P2002' ||
  (typeof (e as { message?: unknown } | null)?.message === 'string' &&
    (e as { message: string }).message.includes('Unique constraint'));

export const isUniqueViolation = isUnique;

/** The archive triggers raise SQLSTATE 55000 with this message when a write races an archive. */
export function isArchivedViolation(e: unknown): boolean {
  const text = String((e as { message?: unknown } | null)?.message ?? '');
  const cause = JSON.stringify((e as { meta?: unknown } | null)?.meta ?? '');
  return /archived and read-only/.test(text) || /archived and read-only/.test(cause);
}
