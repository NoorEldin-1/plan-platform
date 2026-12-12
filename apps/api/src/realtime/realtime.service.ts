import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import {
  REALTIME_CHANNEL,
  createRealtimePublisher,
  parseEnvelope,
  type RealtimePublisher,
} from '@plan/notifications';
import { Redis } from 'ioredis';
import type { Server } from 'socket.io';
import { REALTIME_CONFIG, type RealtimeConfig } from './realtime.config.js';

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
      this.io?.to(envelope.room).emit(envelope.event, envelope.data);
    });
    // Not awaited: the API must boot even while Valkey is down (ioredis re-subscribes after a reconnect).
    this.subscriber
      .subscribe(REALTIME_CHANNEL)
      .catch((error: Error) => this.logger.warn(`subscribe failed: ${error.message}`));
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
        if (envelope) this.io?.to(envelope.room).emit(envelope.event, envelope.data);
      },
    }).publish(room, event, data);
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
    await Promise.allSettled([this.subscriber?.quit(), this.publisher?.quit()]);
  }
}
