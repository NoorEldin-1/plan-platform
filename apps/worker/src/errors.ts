/** The event can never be delivered (malformed, undecodable): dead-letter it, do not retry. */
export class PermanentDeliveryError extends Error {
  override readonly name = 'PermanentDeliveryError';
}

/** Delivery is already in progress elsewhere or a dependency is momentarily unavailable: retry with backoff. */
export class TransientDeliveryError extends Error {
  override readonly name = 'TransientDeliveryError';
}
