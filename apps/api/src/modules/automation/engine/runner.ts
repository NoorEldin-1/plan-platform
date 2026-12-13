import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { PrismaClient } from '@plan/database';
import { DB } from '../../../database/database.module.js';
import { AutomationExecutor, type RunOutcome } from './executor.js';

export interface RunnerTickResult {
  due: number;
  outcomes: Partial<Record<RunOutcome, number>>;
}

interface DueRow {
  organization_id: string;
  run_id: string;
}

/**
 * Picks up runs to execute (queued and due, or abandoned by a dead executor) and executes them. Safe with any number
 * of API instances: discovery is a read-only cross-tenant scan of ids, and each run is claimed under a row lock
 * (`FOR UPDATE SKIP LOCKED`) in its own tenant transaction. The database is the source of truth for every run.
 *
 * Polls every AUTOMATION_RUNNER_INTERVAL_MS (default 2000). AUTOMATION_RUNNER=off disables the loop (tests drive
 * `tick()` themselves; NODE_ENV=test never starts it).
 */
@Injectable()
export class AutomationRunner implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AutomationRunner.name);
  private timer: NodeJS.Timeout | undefined;
  private stopping = false;
  private current: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly executor: AutomationExecutor,
  ) {}

  async tick(now: Date = new Date(), batchSize = 50): Promise<RunnerTickResult> {
    const rows = await this.db.$queryRaw<DueRow[]>`
      SELECT "organization_id", "run_id" FROM plan_automation_runs_due(${now}::timestamptz, ${batchSize}::int)`;
    const result: RunnerTickResult = { due: rows.length, outcomes: {} };
    for (const row of rows) {
      let outcome: RunOutcome;
      try {
        outcome = await this.executor.execute(row.organization_id, row.run_id, now);
      } catch (e) {
        this.logger.error(
          `automation run ${row.run_id} could not be executed: ${e instanceof Error ? e.name : 'error'}`,
        );
        continue;
      }
      result.outcomes[outcome] = (result.outcomes[outcome] ?? 0) + 1;
    }
    return result;
  }

  /** Ticks until nothing is due any more (bounded): tests and operators use it to drain a cascade of runs. */
  async drain(now: Date = new Date(), maxTicks = 20): Promise<RunnerTickResult[]> {
    const out: RunnerTickResult[] = [];
    for (let i = 0; i < maxTicks; i++) {
      const r = await this.tick(now);
      out.push(r);
      if (r.due === 0) break;
    }
    return out;
  }

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test' || process.env.AUTOMATION_RUNNER === 'off') return;
    const interval = Math.max(
      250,
      Number(process.env.AUTOMATION_RUNNER_INTERVAL_MS ?? 2000) || 2000,
    );
    const loop = (): void => {
      if (this.stopping) return;
      this.current = this.tick()
        .catch((e: unknown) =>
          this.logger.error(
            `automation runner tick failed: ${e instanceof Error ? e.name : 'error'}`,
          ),
        )
        .finally(() => {
          if (!this.stopping) this.timer = setTimeout(loop, interval);
        });
    };
    this.timer = setTimeout(loop, interval);
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    await this.current;
  }
}
