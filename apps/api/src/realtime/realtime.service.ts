import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import {
  REALTIME_CHANNEL,
  createRealtimePublisher,
  parseEnvelope,
  realtimeRooms,
  type RealtimePublisher,
} from '@plan/notifications';
import { Redis } from 'ioredis';
import type { Server } from 'socket.io';
import { REALTIME_CONFIG, type RealtimeConfig } from './realtime.config.js';

/** Internal control event on the bus: sockets of the addressed room leave `data.room`. Never emitted to clients. */
const EVICT_EVENT = 'realtime.evict';

function evictionOf(envelope: { event: string; data: unknown }): string | null {
  if (envelope.event !== EVICT_EVENT) return null;
  const room = (envelope.data as { room?: unknown } | null)?.room;
  return typeof room === 'string' ? room : null;
}

/**
 * Realtime fan-out for the whole API. Producers call `publish(room, event, data)`; with Valkey configured the
 * envelope goes through pub/sub (so the worker and every API instance share one bus), otherwise it is delivered
 * to this process only. The Socket.IO server (see RealtimeGateway) registers itself through `bind`.
 *
 * Rooms are built with `realtimeRooms` from `@plan/notifications`; they always start with the organization id.
 */
@Injectable()
export class RealtimeService implements RealtimePublisher, OnApplicationShutdown {
  private readonly logger = new Logger(RealtimeService.name);
  private io: Server | undefined;
  private publisher: Redis | undefined;
  private subscriber: Redis | undefined;
  private viaValkey: RealtimePublisher | undefined;

  constructor(@Inject(REALTIME_CONFIG) private readonly config: RealtimeConfig) {}

  /** The connection for commands (presence); undefined without Valkey. */
  get valkey(): Redis | undefined {
    return this.publisher;
  }

  /** Called once by the gateway when the Socket.IO server exists. */
  async bind(io: Server): Promise<void> {
    this.io = io;
    if (!this.config.valkeyUrl) {
      this.logger.warn('VALKEY_URL is not set: realtime events stay inside this process');
      return;
    }
    this.publisher = this.connect(this.config.valkeyUrl);
    this.subscriber = this.connect(this.config.valkeyUrl);
    this.viaValkey = createRealtimePublisher(this.publisher);
    this.subscriber.on('message', (_channel: string, raw: string) => {
      const envelope = parseEnvelope(raw);
      if (!envelope) {
        this.logger.warn('dropped a malformed realtime envelope');
        return;
      }
      this.deliver(envelope);
    });
    // Not awaited: the API must boot even while Valkey is down (ioredis re-subscribes after a reconnect).
    this.subscriber
      .subscribe(REALTIME_CHANNEL)
      .catch((error: Error) => this.logger.warn(`subscribe failed: ${error.message}`));
  }

  /**
   * Hands one validated envelope to this instance's sockets. The ONE place both paths (Valkey subscriber and the
   * in-process path) end in: a control envelope evicts, anything else is emitted to the room.
   */
  deliver(envelope: { room: string; event: string; data: unknown }): void {
    if (envelope.event === EVICT_EVENT) {
      // A control envelope never reaches a client socket, valid or not.
      const evict = evictionOf(envelope);
      if (evict) this.io?.in(envelope.room).socketsLeave(evict);
      return;
    }
    this.io?.to(envelope.room).emit(envelope.event, envelope.data);
  }

  async publish(room: string, event: string, data: unknown): Promise<void> {
    if (this.viaValkey) {
      await this.viaValkey.publish(room, event, data);
      return;
    }
    // Same validation as the Valkey path, delivered locally.
    await createRealtimePublisher({
      publish: async (_channel, message) => {
        const envelope = parseEnvelope(message);
        if (envelope) this.deliver(envelope);
      },
    }).publish(room, event, data);
  }

  /**
   * Removes `userId`'s sockets from one resource room, at once, on THIS instance and (through the same Valkey
   * bus as every event) on every other API instance: a revoked client must not receive another event. The
   * periodic re-check in the gateway remains the backstop for an instance that was unreachable.
   */
  evictFromResource(
    organizationId: string,
    userId: string,
    type: string,
    resourceId: string,
  ): void {
    const userRoom = realtimeRooms.user(organizationId, userId);
    const resourceRoom = realtimeRooms.resource(organizationId, type, resourceId);
    this.io?.in(userRoom).socketsLeave(resourceRoom);
    if (this.viaValkey) {
      this.viaValkey
        .publish(userRoom, EVICT_EVENT, { room: resourceRoom })
        .catch((error: Error) => this.logger.warn(`eviction broadcast failed: ${error.message}`));
    }
  }

  private connect(url: string): Redis {
    const client = new Redis(url, {
      maxRetriesPerRequest: null,
      retryStrategy: (n) => Math.min(n * 200, 2000),
    });
    client.on('error', (error) => this.logger.warn(`valkey: ${error.message}`));
    return client;
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([this.subscriber, this.publisher].map((client) => client && end(client)));
  }
}

/** QUIT sends what is still queued, but waits for ever on a connection that is down: the process must exit. */
export async function end(client: Pick<Redis, 'quit' | 'disconnect'>, ms = 1000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  await Promise.race([client.quit().catch(() => undefined), late]);
  clearTimeout(timer);
  client.disconnect();
}
