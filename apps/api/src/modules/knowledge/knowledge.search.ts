import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { Tx } from '@plan/database';
import {
  PostgresSearchAdapter,
  normalizeText,
  type SearchAdapter,
  type SearchHit,
  type SearchQueryArgs,
} from '@plan/search';
import { FeatureFlagsService } from '../tenant-settings/feature-flags.service.js';

/** The optional Meilisearch adapter (null when MEILISEARCH_URL is not configured). */
export const MEILISEARCH_ADAPTER = Symbol.for('plan:meilisearch-adapter');

/**
 * Chooses the search backend for knowledge search (task 4.5). Postgres full-text search is the default and the
 * fallback; Meilisearch answers only when it is configured AND the tenant's flag `search.meilisearch` is on. Either
 * way the result is a list of CANDIDATES: the knowledge service re-checks every one with the permission rule.
 */
@Injectable()
export class KnowledgeSearchBackend {
  private readonly log = new Logger('KnowledgeSearch');

  constructor(
    private readonly flags: FeatureFlagsService,
    @Optional() @Inject(MEILISEARCH_ADAPTER) private readonly meili: SearchAdapter | null = null,
  ) {}

  /** Resolved before the tenant transaction opens (the flag read uses its own). */
  async useMeilisearch(organizationId: string): Promise<boolean> {
    if (!this.meili) return false;
    return this.flags.isEnabled(organizationId, 'search.meilisearch');
  }

  async candidates(tx: Tx, args: SearchQueryArgs, useMeili: boolean): Promise<SearchHit[]> {
    if (useMeili && this.meili) {
      try {
        // Until the tenant's complete build succeeded (marker), PostgreSQL answers instead of a partial index.
        if (await this.meili.isReady(args.organizationId)) {
          const hits = await this.meili.query({ ...args, q: normalizeText(args.q) });
          if (hits.length >= args.limit) return hits;
          // Meilisearch does not stem Arabic: the Arabic-aware PostgreSQL matcher tops the list up (ASSIST-11).
          const seen = new Set(hits.map((h) => h.id));
          const more = (await this.postgres(tx).query(args)).filter((h) => !seen.has(h.id));
          return [...hits, ...more].slice(0, args.limit);
        }
      } catch (error) {
        // Index not built yet, or Meilisearch unreachable: search keeps working on Postgres.
        this.log.warn(`Meilisearch unavailable, using PostgreSQL: ${String(error)}`);
      }
    }
    return this.postgres(tx).query(args);
  }

  private postgres(tx: Tx): PostgresSearchAdapter {
    return new PostgresSearchAdapter((sql, params) => tx.$queryRawUnsafe(sql, ...params));
  }
}
