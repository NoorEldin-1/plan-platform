import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import type { PrismaClient } from '@plan/database';
import { Redis } from 'ioredis';
import { DB } from '../database/database.module.js';
import type { ReadinessProbe } from './readiness.js';

/** The Valkey connection used for readiness; `null` when VALKEY_URL is not configured. */
export const VALKEY = Symbol.for('plan:valkey');
/** Every probe `/ready` runs. */
export const READINESS_PROBES = Symbol.for('plan:readiness-probes');

/** Builds the (lazy-failing, auto-reconnecting) Valkey client for a configured URL. */
export function createValkeyClient(url: string): Redis {
  const client = new Redis(url, {
    // Never queue commands while down: a readiness PING must fail fast, not wait for the reconnect.
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 2000,
    retryStrategy: (attempt) => Math.min(attempt * 200, 2000),
  });
  // ioredis emits 'error' on every failed (re)connect; without a listener Node would crash the process.
  client.on('error', () => undefined);
  return client;
}

export function createReadinessProbes(db: PrismaClient, valkey: Redis | null): ReadinessProbe[] {
  const probes: ReadinessProbe[] = [
    {
      name: 'database',
      check: async () => {
        await db.$queryRaw`SELECT 1`;
      },
    },
  ];
  if (valkey) {
    probes.push({
      name: 'valkey',
      check: async () => {
        const reply = await valkey.ping();
        if (reply !== 'PONG') throw new Error(`unexpected PING reply: ${reply}`);
      },
    });
  }
  return probes;
}

@Module({
  providers: [
    {
      provide: VALKEY,
      useFactory: (): Redis | null => {
        const url = process.env.VALKEY_URL?.trim();
        return url ? createValkeyClient(url) : null;
      },
    },
    {
      provide: READINESS_PROBES,
      useFactory: (db: PrismaClient, valkey: Redis | null): ReadinessProbe[] =>
        createReadinessProbes(db, valkey),
      inject: [DB, VALKEY],
    },
  ],
  // VALKEY is shared with the rate limiter (one connection per process).
  exports: [READINESS_PROBES, VALKEY],
})
export class ReadinessModule implements OnApplicationShutdown {
  constructor(@Inject(VALKEY) private readonly valkey: Redis | null) {}

  onApplicationShutdown(): void {
    this.valkey?.disconnect();
  }
}
