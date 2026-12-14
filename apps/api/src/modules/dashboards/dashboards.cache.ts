import { createHash } from 'node:crypto';

/**
 * Short-lived cache of computed executive dashboards (task 4.9). The dashboard aggregates over every visible project
 * of the organization (about a second on a large one), and the same view is typically opened by several people.
 *
 * Safety rules:
 * - Authorization is never cached: the caller's visible project set is recomputed on every request, and it is part
 *   of the key, so two callers share an entry only when they may see exactly the same records.
 * - The organization id is part of the key AND stored with the entry and re-checked on read, so an entry can never
 *   be served to another tenant, even on a hash collision.
 * - Invalidation: every domain write records an audit row, so the entry stores the organization's latest audit row
 *   (the "version") and is dropped as soon as a newer one exists. The TTL bounds anything not audited (worker
 *   escalations, the passing of time inside a day).
 */
export const DASHBOARD_CACHE_TTL_MS = 30_000;
const MAX_ENTRIES = 500;

export interface DashboardScope {
  organizationId: string;
  /** Everything else the result depends on: filters, period, today, visible projects and their flags. */
  view: unknown;
}

interface Entry<T> {
  organizationId: string;
  version: string;
  expiresAt: number;
  value: T;
}

export function dashboardCacheKey(scope: DashboardScope): string {
  const digest = createHash('sha256').update(JSON.stringify(scope.view)).digest('hex');
  return `${scope.organizationId}:${digest}`;
}

export class DashboardCache<T> {
  private readonly entries = new Map<string, Entry<T>>();

  constructor(
    private readonly ttlMs = DASHBOARD_CACHE_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  get(scope: DashboardScope, version: string): T | undefined {
    if (this.ttlMs <= 0) return undefined;
    const key = dashboardCacheKey(scope);
    const e = this.entries.get(key);
    if (!e) return undefined;
    if (
      e.organizationId !== scope.organizationId ||
      e.version !== version ||
      e.expiresAt <= this.now()
    ) {
      this.entries.delete(key);
      return undefined;
    }
    return e.value;
  }

  set(scope: DashboardScope, version: string, value: T): void {
    if (this.ttlMs <= 0) return;
    const key = dashboardCacheKey(scope);
    this.entries.delete(key);
    if (this.entries.size >= MAX_ENTRIES) {
      // Map keeps insertion order: drop the oldest entry.
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, {
      organizationId: scope.organizationId,
      version,
      expiresAt: this.now() + this.ttlMs,
      value,
    });
  }

  get size(): number {
    return this.entries.size;
  }
}
