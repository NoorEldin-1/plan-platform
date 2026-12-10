/**
 * Remembers which outbox events were already delivered so an at-least-once outbox never sends the same
 * e-mail twice. A durable implementation (the worker can back it with `idempotency_keys` or Valkey) is
 * plugged in through this interface; the in-memory one is correct for a single process.
 */
export type ClaimResult = 'claimed' | 'already_sent' | 'in_progress';

export interface DeliveryLedger {
  /** Atomically reserves `key` for the caller. Only one caller can get `claimed`. */
  claim(key: string): Promise<ClaimResult>;
  /** The delivery succeeded: the key stays reserved for good. */
  markSent(key: string): Promise<void>;
  /** The delivery failed: free the key so a retry can claim it again. */
  release(key: string): Promise<void>;
}

export function createInMemoryLedger(): DeliveryLedger {
  const state = new Map<string, 'in_progress' | 'sent'>();
  return {
    async claim(key) {
      const current = state.get(key);
      if (current === 'sent') return 'already_sent';
      if (current === 'in_progress') return 'in_progress';
      state.set(key, 'in_progress');
      return 'claimed';
    },
    async markSent(key) {
      state.set(key, 'sent');
    },
    async release(key) {
      if (state.get(key) === 'in_progress') state.delete(key);
    },
  };
}
