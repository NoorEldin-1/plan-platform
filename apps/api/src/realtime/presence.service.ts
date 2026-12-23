import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { RealtimeService } from './realtime.service.js';

/** How often an instance says that its people are still here, and how long that holds without a new word. */
const HEARTBEAT_MS = 30_000;
const HOLD_MS = 75_000;
/** More people than this at once are not listed (the dots are a hint, not a register). */
const MAX = 2000;

const key = (organizationId: string): string => `plan:presence:${organizationId}`;

/**
 * Who has a live connection now. Every API instance counts its own sockets and keeps them in one Valkey sorted set per
 * organization (score = until when), so an instance that dies is forgotten by itself. Nothing is written to the
 * database. Without Valkey, or while it is down, only the people of this instance are known.
 */
@Injectable()
export class PresenceService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(PresenceService.name);
  /** organization -> user -> open sockets on this instance */
  private readonly local = new Map<string, Map<string, number>>();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly realtime: RealtimeService) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.heartbeat(), HEARTBEAT_MS).unref();
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  connected(organizationId: string, userId: string): void {
    const users = this.local.get(organizationId) ?? new Map<string, number>();
    this.local.set(organizationId, users);
    const sockets = users.get(userId) ?? 0;
    users.set(userId, sockets + 1);
    if (sockets === 0) void this.write(organizationId, [userId]);
  }

  disconnected(organizationId: string, userId: string): void {
    const users = this.local.get(organizationId);
    const sockets = users?.get(userId);
    if (!users || !sockets) return;
    if (sockets > 1) {
      users.set(userId, sockets - 1);
      return;
    }
    users.delete(userId);
    if (users.size === 0) this.local.delete(organizationId);
    // Connected to another instance too: its next heartbeat brings the person back.
    this.realtime.valkey?.zrem(key(organizationId), userId).catch((e: Error) => this.warn(e));
  }

  async online(organizationId: string): Promise<string[]> {
    const here = this.local.get(organizationId)?.keys() ?? [];
    const valkey = this.realtime.valkey;
    if (valkey?.status !== 'ready') return [...here];
    try {
      const all = await valkey.zrangebyscore(
        key(organizationId),
        Date.now(),
        '+inf',
        'LIMIT',
        0,
        MAX,
      );
      return [...new Set([...all, ...here])];
    } catch (e) {
      this.warn(e as Error);
      return [...here];
    }
  }

  private async heartbeat(): Promise<void> {
    for (const [organizationId, users] of this.local)
      await this.write(organizationId, [...users.keys()]);
  }

  private async write(organizationId: string, userIds: readonly string[]): Promise<void> {
    const valkey = this.realtime.valkey;
    if (valkey?.status !== 'ready') return;
    const until = Date.now() + HOLD_MS;
    try {
      await valkey
        .multi()
        .zadd(key(organizationId), ...userIds.flatMap((u) => [until, u]))
        .zremrangebyscore(key(organizationId), 0, Date.now())
        .pexpire(key(organizationId), HOLD_MS * 2)
        .exec();
    } catch (e) {
      this.warn(e as Error);
    }
  }

  private warn(e: Error): void {
    this.logger.warn(`presence: ${e.message}`);
  }
}
