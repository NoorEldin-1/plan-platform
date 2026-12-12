import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { conflict, unprocessable } from '../organizations/errors.js';

/** Machine-readable codes added by the budget API (part of the contract). */
export const BUDGET_ERROR = {
  CURRENCY_REQUIRED: 'BUDGET_CURRENCY_REQUIRED',
  CURRENCY_MISMATCH: 'BUDGET_CURRENCY_MISMATCH',
  CURRENCY_LOCKED: 'BUDGET_CURRENCY_LOCKED',
  LINE_HAS_EXPENSES: 'BUDGET_LINE_HAS_EXPENSES',
} as const;

export const currencyRequired = (): UnprocessableEntityException =>
  unprocessable(
    BUDGET_ERROR.CURRENCY_REQUIRED,
    'Set the project currency before adding budget lines',
    { field: 'currency' },
  );

export const currencyMismatch = (projectCurrency: string): UnprocessableEntityException =>
  unprocessable(
    BUDGET_ERROR.CURRENCY_MISMATCH,
    `The budget currency must match the project currency (${projectCurrency})`,
    { field: 'currency', projectCurrency },
  );

export const currencyLocked = (): ConflictException =>
  conflict(BUDGET_ERROR.CURRENCY_LOCKED, 'The currency cannot change once the budget has lines');

export const lineHasExpenses = (): ConflictException =>
  conflict(BUDGET_ERROR.LINE_HAS_EXPENSES, 'A line with logged expenses cannot be deleted');
