/** The event can never be delivered (malformed, undecodable): dead-letter it, do not retry. */
export class PermanentDeliveryError extends Error {
  override readonly name = 'PermanentDeliveryError';
}

/** Delivery is already in progress elsewhere or a dependency is momentarily unavailable: retry with backoff. */
export class TransientDeliveryError extends Error {
  override readonly name: string = 'TransientDeliveryError';
}

/** Attempts a {@link DependencyDownError} gets at least (with the default backoff: well over an hour of retries). */
export const DEPENDENCY_DOWN_MIN_ATTEMPTS = 20;

/**
 * A dependency the work cannot be done without is down (ClamAV restarting, the object store unreachable): retry with
 * backoff for longer than an ordinary failure, so an outage of minutes does not dead-letter the work.
 */
export class DependencyDownError extends TransientDeliveryError {
  override readonly name = 'DependencyDownError';
  readonly minAttempts = DEPENDENCY_DOWN_MIN_ATTEMPTS;
}
