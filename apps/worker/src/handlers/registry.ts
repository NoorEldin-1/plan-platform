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

export class HandlerRegistry {
  private readonly byType = new Map<string, EventHandler>();

  register(handler: EventHandler): this {
    for (const type of handler.eventTypes) {
      const existing = this.byType.get(type);
      if (existing) throw new Error(`Event type ${type} is already handled by ${existing.name}`);
      this.byType.set(type, handler);
    }
    return this;
  }

  get(eventType: string): EventHandler | undefined {
    return this.byType.get(eventType);
  }

  has(eventType: string): boolean {
    return this.byType.has(eventType);
  }

  eventTypes(): string[] {
    return [...this.byType.keys()].sort();
  }
}
