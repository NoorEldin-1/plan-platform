import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { ORG_ERROR, conflict, unprocessable } from '../organizations/errors.js';

/** Machine-readable codes added by the sprints / backlog API (part of the contract). */
export const SPRINT_ERROR = {
  NAME_TAKEN: 'SPRINT_NAME_TAKEN',
  DATES_OVERLAP: 'SPRINT_DATES_OVERLAP',
  INVALID_DATES: 'SPRINT_INVALID_DATES',
  ALREADY_ACTIVE: 'SPRINT_ALREADY_ACTIVE',
  NOT_PLANNED: 'SPRINT_NOT_PLANNED',
  NOT_ACTIVE: 'SPRINT_NOT_ACTIVE',
  CLOSED: 'SPRINT_CLOSED',
  BAD_CLOSE_TARGET: 'SPRINT_BAD_CLOSE_TARGET',
  TASK_NOT_PLANNABLE: 'TASK_NOT_PLANNABLE',
  ANCHOR_INVALID: 'BACKLOG_ANCHOR_INVALID',
} as const;

export const nameTaken = (name: string): ConflictException =>
  conflict(SPRINT_ERROR.NAME_TAKEN, `A sprint named ${name} already exists in this project`, {
    name,
  });

export const datesOverlap = (other: string): ConflictException =>
  conflict(SPRINT_ERROR.DATES_OVERLAP, 'The dates overlap another open sprint of this project', {
    sprint: other,
  });

export const invalidDates = (): UnprocessableEntityException =>
  unprocessable(SPRINT_ERROR.INVALID_DATES, 'The end date must be on or after the start date', {
    fields: { endDate: ['must be on or after the start date'] },
  });

export const alreadyActive = (other: string): ConflictException =>
  conflict(SPRINT_ERROR.ALREADY_ACTIVE, `${other} is still active: close it first`, {
    sprint: other,
  });

export const notPlanned = (): ConflictException =>
  conflict(SPRINT_ERROR.NOT_PLANNED, 'Only a planned sprint can be started');

export const notActive = (): ConflictException =>
  conflict(SPRINT_ERROR.NOT_ACTIVE, 'Only an active sprint can be closed');

export const sprintClosed = (): ConflictException =>
  conflict(SPRINT_ERROR.CLOSED, 'A closed sprint is read-only');

export const badCloseTarget = (reason: string): UnprocessableEntityException =>
  unprocessable(SPRINT_ERROR.BAD_CLOSE_TARGET, reason, { field: 'moveTo' });

export const taskNotPlannable = (): UnprocessableEntityException =>
  unprocessable(
    SPRINT_ERROR.TASK_NOT_PLANNABLE,
    'Completed and cancelled tasks cannot be planned into a sprint or the backlog',
  );

export const anchorInvalid = (): UnprocessableEntityException =>
  unprocessable(
    SPRINT_ERROR.ANCHOR_INVALID,
    'The task to place the item after is not in the target list',
    { field: 'afterTaskId' },
  );

export const referenceInvalid = (field: string, message: string): UnprocessableEntityException =>
  unprocessable(ORG_ERROR.REFERENCE_INVALID, message, { field });

const text = (e: unknown): string => {
  const err = e as { message?: unknown; meta?: unknown; cause?: unknown } | null;
  return [
    String(err?.message ?? ''),
    JSON.stringify(err?.meta ?? ''),
    JSON.stringify(err?.cause ?? ''),
  ].join(' ');
};

/** Database guards that fire when a write races the API's own pre-checks. */
export function sprintGuardViolation(
  e: unknown,
): 'closed' | 'active_taken' | 'name_taken' | 'illegal' | null {
  const t = text(e);
  if (/sprint_closed/.test(t)) return 'closed';
  if (/sprints_one_active_per_project/.test(t)) return 'active_taken';
  if (/sprints_organization_id_project_id_name_key/.test(t)) return 'name_taken';
  if (/sprint_illegal_transition|sprint_identity_immutable/.test(t)) return 'illegal';
  return null;
}
