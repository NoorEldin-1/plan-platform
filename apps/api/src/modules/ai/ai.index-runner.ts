import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { PrismaClient } from '@plan/database';
import { DB } from '../../database/database.module.js';
import { FeatureFlagsService } from '../tenant-settings/index.js';
import { AiRetrievalService, INDEX_BATCH } from './ai.retrieval.service.js';

/** After a budget or outage refusal, an organization is left alone this long (the queue waits, nothing is lost). */
export const INDEX_PAUSE_MS = 10 * 60 * 1000;

export interface IndexTickResult {
  organizations: number;
  indexed: number;
  /** Organizations paused this tick (budget exhausted or the model unavailable). */
  paused: string[];
}

/**
 * Background retrieval indexer (task 4.4): drains `ai_index_queue` (backfills and edits) in bounded batches per
 * organization, embedding through the AI gateway with no user (`actor_user_id` null, purpose `assistant.index`), so
 * the organization's policy, budget, redaction and audit apply and no asking user is charged. When the budget runs
 * out or the model is unavailable the organization is paused for {@link INDEX_PAUSE_MS} and resumes on a later tick
 * from what is still queued. Safe with several API instances: discovery reads ids only, and a source processed twice
 * is skipped by its content hash.
 *
 * Polls every AI_INDEX_RUNNER_INTERVAL_MS (default 30000). AI_INDEX_RUNNER=off disables it; NODE_ENV=test never
 * starts it (tests call `tick()`).
 */
@Injectable()
export class AiIndexRunner implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AiIndexRunner.name);
  private readonly pausedUntil = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;
  private stopping = false;
  private current: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly retrieval: AiRetrievalService,
    private readonly flags: FeatureFlagsService,
  ) {}

  async tick(now: Date = new Date(), maxOrgs = 20, batch = INDEX_BATCH): Promise<IndexTickResult> {
    const rows = await this.db.$queryRaw<{ organization_id: string }[]>`
      SELECT "organization_id" FROM plan_ai_index_due(${maxOrgs}::int)`;
    const result: IndexTickResult = { organizations: rows.length, indexed: 0, paused: [] };
    for (const { organization_id: orgId } of rows) {
      if ((this.pausedUntil.get(orgId) ?? 0) > now.getTime()) continue;
      this.pausedUntil.delete(orgId);
      if (!(await this.flags.isEnabled(orgId, 'ai'))) continue;
      try {
        result.indexed += await this.retrieval.index(
          { orgId, actorId: null, correlationId: null },
          batch,
        );
      } catch (e) {
        // The gateway's refusals, already mapped: 429 AI_BUDGET_EXCEEDED, 503 AI_UNAVAILABLE.
        if (e instanceof HttpException && [429, 503].includes(e.getStatus())) {
          this.pausedUntil.set(orgId, now.getTime() + INDEX_PAUSE_MS);
          result.paused.push(orgId);
          this.logger.warn(`retrieval indexing paused for an organization (${e.getStatus()})`);
          continue;
        }
        this.logger.error(`retrieval indexing failed: ${e instanceof Error ? e.name : 'error'}`);
      }
    }
    return result;
  }

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test' || process.env.AI_INDEX_RUNNER === 'off') return;
    const interval = Math.max(
      1000,
      Number(process.env.AI_INDEX_RUNNER_INTERVAL_MS ?? 30_000) || 30_000,
    );
    const loop = (): void => {
      if (this.stopping) return;
      this.current = this.tick()
        .catch((e: unknown) =>
          this.logger.error(`ai index tick failed: ${e instanceof Error ? e.name : 'error'}`),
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
