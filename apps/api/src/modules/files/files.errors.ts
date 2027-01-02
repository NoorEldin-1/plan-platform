import {
  GoneException,
  HttpException,
  HttpStatus,
  ServiceUnavailableException,
  type ConflictException,
  type UnprocessableEntityException,
} from '@nestjs/common';
import { conflict, unprocessable } from '../organizations/errors.js';

/** Machine-readable codes added by the files API (part of the contract). */
export const FILE_ERROR = {
  UNSUPPORTED_TARGET: 'FILE_TARGET_UNSUPPORTED',
  NOT_AVAILABLE: 'FILE_NOT_AVAILABLE',
  UPLOAD_INCOMPLETE: 'UPLOAD_INCOMPLETE',
  UPLOAD_EXPIRED: 'UPLOAD_EXPIRED',
  UPLOAD_BUSY: 'UPLOAD_BUSY',
  TOO_MANY_PENDING: 'TOO_MANY_PENDING_UPLOADS',
  STORAGE_UNAVAILABLE: 'FILES_UNAVAILABLE',
  IN_USE: 'FILE_IN_USE',
} as const;

/** Policy violations of an upload keep the storage package's code, prefixed: FILE_SIZE_EXCEEDED, ... */
export const uploadRejected = (code: string, message: string): UnprocessableEntityException =>
  unprocessable(`FILE_${code}`, message);

export const unsupportedTarget = (type: string): UnprocessableEntityException =>
  unprocessable(
    FILE_ERROR.UNSUPPORTED_TARGET,
    'Files cannot be attached to this kind of resource',
    {
      resourceType: type,
    },
  );

export type FileUse = 'client_share' | 'task_submission' | 'stage_output' | 'profile_item';

const IN_USE_MESSAGE: Record<FileUse, string> = {
  client_share: 'This version is shared with the client; stop sharing it first',
  task_submission: 'The file was handed in with a task and is part of its record',
  stage_output: 'The file is linked to a stage of a project; unlink it there first',
  profile_item: 'The file is used in the Profile tab of the project; remove it there first',
};

/** Deleting the file would leave something else pointing at nothing. */
export const fileInUse = (usedBy: FileUse): ConflictException =>
  conflict(FILE_ERROR.IN_USE, IN_USE_MESSAGE[usedBy], { usedBy });

/** The file exists and the caller may see it, but it cannot be used (yet, or ever). */
export const notAvailable = (status: string): ConflictException =>
  conflict(
    FILE_ERROR.NOT_AVAILABLE,
    status === 'quarantined'
      ? 'The file was quarantined by the virus scan'
      : 'The file is not available yet',
    { status },
  );

export const uploadIncomplete = (): ConflictException =>
  conflict(FILE_ERROR.UPLOAD_INCOMPLETE, 'The file has not been uploaded yet');

export const uploadExpired = (): GoneException =>
  new GoneException({
    code: FILE_ERROR.UPLOAD_EXPIRED,
    message: 'The upload expired; start a new one',
  });

/** Too many uploads are being verified right now (or this one already is). The controller adds `Retry-After`. */
export class UploadBusyException extends ServiceUnavailableException {
  readonly retryAfterSeconds = 2;
  constructor() {
    super({
      code: FILE_ERROR.UPLOAD_BUSY,
      message: 'Other uploads are being checked; try again in a moment',
    });
  }
}

export const tooManyPending = (limit: number): HttpException =>
  new HttpException(
    {
      code: FILE_ERROR.TOO_MANY_PENDING,
      message: 'Too many unfinished uploads; finish or wait for them to expire',
      details: { limit },
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );

export const storageUnavailable = (): ServiceUnavailableException =>
  new ServiceUnavailableException({
    code: FILE_ERROR.STORAGE_UNAVAILABLE,
    message: 'File storage is not available',
  });
