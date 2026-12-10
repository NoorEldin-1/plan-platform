import type { EmailMessage, EmailTransport, SentEmail } from './transport.js';

/**
 * Test double: records messages instead of sending them. Exposed only through the
 * `@plan/notifications/testing` entry point and it refuses to be created in production
 * (there is no mock transport in a production process).
 */
export interface MemoryTransport extends EmailTransport {
  readonly sent: readonly EmailMessage[];
  /** Makes the next `send` calls fail (to test retry handling). */
  failNext(error?: Error, times?: number): void;
}

export function createMemoryTransport(
  env: Record<string, string | undefined> = process.env,
): MemoryTransport {
  if (env.NODE_ENV === 'production') {
    throw new Error('The in-memory e-mail transport is not available in production');
  }
  const sent: EmailMessage[] = [];
  let failures = 0;
  let failure: Error = new Error('simulated transport failure');
  return {
    sent,
    failNext(error, times = 1) {
      failures = times;
      if (error) failure = error;
    },
    async send(message): Promise<SentEmail> {
      if (failures > 0) {
        failures -= 1;
        throw failure;
      }
      sent.push(message);
      return { messageId: `<memory-${sent.length}@plan.test>` };
    },
  };
}
