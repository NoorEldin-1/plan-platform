import {
  ConflictException,
  ForbiddenException,
  GoneException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ReportError } from '@plan/reports';
import { conflict, notFound, unprocessable } from '../organizations/errors.js';

/** Machine-readable codes added by the reports API (part of the contract). */
export const REPORT_ERROR = {
  UNKNOWN_TYPE: 'REPORT_UNKNOWN_TYPE',
  INVALID_PERIOD: 'REPORT_INVALID_PERIOD',
  EXPORT_NOT_READY: 'EXPORT_NOT_READY',
  EXPORT_EXPIRED: 'EXPORT_EXPIRED',
  EXPORT_ACCESS_REVOKED: 'EXPORT_ACCESS_REVOKED',
  TOO_MANY_EXPORTS: 'TOO_MANY_EXPORTS',
  STORAGE_UNAVAILABLE: 'EXPORT_STORAGE_UNAVAILABLE',
  RECIPIENT_INVALID: 'REPORT_RECIPIENT_INVALID',
} as const;

/** Maps the engine's errors onto the API contract (404 for a project that is not visible, 422 for bad input). */
export function fromReportError(e: unknown): unknown {
  if (!(e instanceof ReportError)) return e;
  switch (e.code) {
    case 'project_not_found':
      return notFound('Project');
    case 'type_forbidden':
      return new ForbiddenException({ code: 'REPORT_TYPE_FORBIDDEN', message: e.message });
    case 'unknown_report_type':
      return unprocessable(REPORT_ERROR.UNKNOWN_TYPE, e.message, { field: 'type' });
    default:
      return unprocessable(REPORT_ERROR.INVALID_PERIOD, e.message, { field: 'from' });
  }
}

export const exportNotReady = (status: string): ConflictException =>
  conflict(REPORT_ERROR.EXPORT_NOT_READY, 'The export is not ready to download', { status });

export const exportExpired = (): GoneException =>
  new GoneException({
    code: REPORT_ERROR.EXPORT_EXPIRED,
    message: 'The export has expired; request it again',
  });

export const exportAccessRevoked = (): ForbiddenException =>
  new ForbiddenException({
    code: REPORT_ERROR.EXPORT_ACCESS_REVOKED,
    message: 'You no longer have access to everything in this export',
  });

export const tooManyExports = (limit: number): ConflictException =>
  conflict(REPORT_ERROR.TOO_MANY_EXPORTS, `At most ${limit} exports can be in progress at once`, {
    limit,
  });

export const storageUnavailable = (): ServiceUnavailableException =>
  new ServiceUnavailableException({
    code: REPORT_ERROR.STORAGE_UNAVAILABLE,
    message: 'Export storage is not configured',
  });

export const recipientInvalid = (ids: readonly string[]) =>
  unprocessable(
    REPORT_ERROR.RECIPIENT_INVALID,
    'Every recipient must be an active member of this organization',
    {
      membershipIds: ids,
    },
  );
