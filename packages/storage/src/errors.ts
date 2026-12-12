/** Raised for configuration problems; fails the process at startup rather than at the first upload. */
export class StorageConfigError extends Error {
  override readonly name = 'StorageConfigError';
}

/** The object store answered with an unexpected status, or could not be reached. */
export class StorageError extends Error {
  override readonly name: string = 'StorageError';
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** The scanner could not give a verdict (down, timed out, protocol error). The file stays unusable; retry later. */
export class ScannerUnavailableError extends Error {
  override readonly name = 'ScannerUnavailableError';
}

/** An object is bigger than the limit the caller allows (checked from its length and again while reading). */
export class ObjectTooLargeError extends StorageError {
  override readonly name = 'ObjectTooLargeError';
}
