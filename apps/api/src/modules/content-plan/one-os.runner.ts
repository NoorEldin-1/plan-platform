import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { PrismaClient } from '@plan/database';
import { DB } from '../../database/database.module.js';
import { ONE_OS_RUNTIME, type OneOsRuntime } from './one-os.config.js';
import { OneOsService } from './one-os.service.js';

/** Looks for organizations whose One OS changes are due and reads each inside its own tenant. */
@Injectable()
export class OneOsRunner implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(OneOsRunner.name);
  private timer: NodeJS.Timeout | undefined;
  private stopping = false;
  private current: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(ONE_OS_RUNTIME) private readonly runtime: OneOsRuntime | null,
    private readonly oneOs: OneOsService,
  ) {}

  /** Returns how many organizations were read. */
  async tick(now: Date = new Date()): Promise<number> {
    const due = await this.db.$queryRaw<{ organization_id: string }[]>`
      SELECT "organization_id" FROM plan_one_os_due(${now}::timestamptz, 50)`;
    let done = 0;
    for (const { organization_id: id } of due) {
      if (this.stopping) break;
      try {
        if (await this.oneOs.sync(id, now)) done += 1;
      } catch (e) {
        this.logger.error(`One OS sync failed: ${e instanceof Error ? e.name : 'error'}`);
      }
    }
    return done;
  }

  onApplicationBootstrap(): void {
    // Tests call `tick()` themselves.
    if (!this.runtime || process.env.NODE_ENV === 'test') return;
    const every = Math.min(30_000, this.runtime.syncEveryMs);
    const loop = (): void => {
      if (this.stopping) return;
      this.current = this.tick()
        .catch((e: unknown) =>
          this.logger.error(`One OS tick failed: ${e instanceof Error ? e.name : 'error'}`),
        )
        .finally(() => {
          if (!this.stopping) this.timer = setTimeout(loop, every);
        });
    };
    this.timer = setTimeout(loop, every);
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    await this.current;
  }
}
