import type { DeliveryLedger } from '@plan/notifications';
import { PermanentDeliveryError } from '../errors.js';
import type { OutboxRecord } from '../outbox/types.js';

/**
 * A consumer of outbox events. `handle` MUST be idempotent on `event.id`: delivery is at-least-once (ADR-003).
 * Throw `PermanentDeliveryError` for events that can never succeed; any other error is retried with backoff.
 */
export interface EventHandler {
  readonly name: string;
  readonly eventTypes: readonly string[];
  handle(event: OutboxRecord): Promise<void>;
}

export interface HandlerRegistryOptions {
  /**
   * Per-tenant ledger used to remember which handler already finished an event, so that when one of several
   * handlers fails and the event is retried, the others are NOT run again. Without it every handler is re-run on a
   * retry (they are idempotent anyway).
   */
  ledger?: (organizationId: string) => DeliveryLedger;
}

const describe = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Runs several handlers of one event type independently: one failing never blocks or repeats the others. */
function fanOut(
  eventType: string,
  handlers: readonly EventHandler[],
  ledger: HandlerRegistryOptions['ledger'],
): EventHandler {
  return {
    name: `fan-out(${handlers.map((h) => h.name).join(',')})`,
    eventTypes: [eventType],
    async handle(event) {
      const l = ledger?.(event.organizationId);
      const failures: { name: string; error: unknown }[] = [];
      for (const handler of handlers) {
        const key = `fanout:${handler.name}:${event.id}`;
        if (l) {
          const claim = await l.claim(key);
          if (claim === 'already_sent') continue;
          if (claim === 'in_progress') {
            failures.push({ name: handler.name, error: new Error('handler already running') });
            continue;
          }
        }
        try {
          await handler.handle(event);
          await l?.markSent(key);
        } catch (error) {
          if (error instanceof PermanentDeliveryError) {
            // Can never succeed: remember it as settled so retries of the others do not repeat it.
            await l?.markSent(key);
          } else {
            await l?.release(key);
          }
          failures.push({ name: handler.name, error });
        }
      }
      if (failures.length === 0) return;
      const text = failures.map((f) => `${f.name}: ${describe(f.error)}`).join('; ');
      if (failures.every((f) => f.error instanceof PermanentDeliveryError))
        throw new PermanentDeliveryError(text);
      throw new Error(text);
    },
  };
}

export class HandlerRegistry {
  private readonly byType = new Map<string, EventHandler[]>();

  constructor(private readonly options: HandlerRegistryOptions = {}) {}

  /** Several handlers may share an event type; they run independently (see {@link fanOut}). */
  register(handler: EventHandler): this {
    for (const type of handler.eventTypes) {
      const list = this.byType.get(type) ?? [];
      if (list.some((h) => h.name === handler.name))
        throw new Error(`Handler ${handler.name} is already registered for event type ${type}`);
      list.push(handler);
      this.byType.set(type, list);
    }
    return this;
  }

  get(eventType: string): EventHandler | undefined {
    const list = this.byType.get(eventType);
    if (!list || list.length === 0) return undefined;
    if (list.length === 1) return list[0];
    return fanOut(eventType, list, this.options.ledger);
  }

  has(eventType: string): boolean {
    return this.byType.has(eventType);
  }

  eventTypes(): string[] {
    return [...this.byType.keys()].sort();
  }
}
