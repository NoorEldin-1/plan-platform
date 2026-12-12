import { ConflictException } from '@nestjs/common';
import { conflict, unprocessable } from '../organizations/errors.js';

export const CHANGE_REQUEST_ERROR = {
  NOT_EDITABLE: 'CHANGE_REQUEST_NOT_EDITABLE',
  NOT_SUBMITTABLE: 'CHANGE_REQUEST_NOT_SUBMITTABLE',
  NOT_WITHDRAWABLE: 'CHANGE_REQUEST_NOT_WITHDRAWABLE',
  APPROVAL_NOT_CONFIGURED: 'CHANGE_REQUEST_APPROVAL_NOT_CONFIGURED',
} as const;

export const notEditable = (status: string): ConflictException =>
  conflict(
    CHANGE_REQUEST_ERROR.NOT_EDITABLE,
    'Only a draft or a request that needs changes can be edited',
    { status },
  );

export const notSubmittable = (status: string): ConflictException =>
  conflict(
    CHANGE_REQUEST_ERROR.NOT_SUBMITTABLE,
    'Only a draft or a request that needs changes can be submitted',
    { status },
  );

export const notWithdrawable = (status: string): ConflictException =>
  conflict(
    CHANGE_REQUEST_ERROR.NOT_WITHDRAWABLE,
    'Only a draft, pending or changes-requested request can be withdrawn',
    { status },
  );

export const approvalNotConfigured = () =>
  unprocessable(
    CHANGE_REQUEST_ERROR.APPROVAL_NOT_CONFIGURED,
    'No approval template is configured for change requests. Ask an administrator to create one.',
  );
