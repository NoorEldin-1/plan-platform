import {
  DEFAULT_LEASE_MS,
  MAX_PROVIDER_TIMEOUT_MS,
  MockProviderAdapter,
  loadRealAdapters,
  parseKeyring,
  type ProviderAdapter,
  type ProviderId,
  type TokenKeyring,
} from '@plan/social-connectors';
import { WorkerConfigError } from '../config.js';

export interface PublishingConfig {
  keyring: TokenKeyring;
  /** Adapters configured in this deployment (real providers with client id + secret; the mock outside production). */
  adapters: ReadonlyMap<ProviderId, ProviderAdapter>;
  /** Pause between scans for due / stuck jobs. */
  intervalMs: number;
  /** Jobs handled per scan. */
  batchSize: number;
  /**
   * A `running` job claimed longer ago than this is presumed crashed and recovered from the attempt ledger. Strictly
   * longer than the attempt lease, so the ledger has already moved an unfinished send to reconciliation by then.
   */
  stuckAfterSeconds: number;
  /** Provider metrics pull (task 3.7b). */
  metrics: MetricsConfig;
  /** Community inbox poll (comments, messages, mentions). */
  inbox: InboxConfig;
  /** Competitor tracking (public figures of followed accounts). */
  competitors: CompetitorsConfig;
}

export interface CompetitorsConfig {
  /** Pause between scans for competitors that are due. */
  scanIntervalMs: number;
  /** A competitor is read again after this many seconds (provider quotas). */
  checkIntervalSeconds: number;
  /** Competitors handled per scan. */
  batchSize: number;
}

export interface InboxConfig {
  /** Pause between scans for accounts that need a poll. */
  scanIntervalMs: number;
  /** An account is polled again after this many seconds. */
  pullIntervalSeconds: number;
  /** Accounts handled per scan. */
  batchSize: number;
  /** Pages read per poll (provider quotas). */
  maxPages: number;
}

export interface MetricsConfig {
  /** Pause between scans for accounts that need a pull. */
  scanIntervalMs: number;
  /** An account is pulled again after this many seconds (one fetch window). */
  pullIntervalSeconds: number;
  /** A newly published post may bring a pull forward, but never closer than this to the last one. */
  minGapSeconds: number;
  /** Only posts published within this many days are measured. */
  lookbackDays: number;
  /** Accounts handled per scan. */
  batchSize: number;
}

type Env = Record<string, string | undefined>;

const MIN_STUCK_SECONDS = Math.ceil(DEFAULT_LEASE_MS / 1000) + 30;

function int(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name]?.trim();
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new WorkerConfigError(`${name} must be an integer between ${min} and ${max}`);
  }
  return n;
}

/**
 * Publishing settings. Same rules as the API: production requires the token keys and refuses the mock provider (a
 * dev/test surface); elsewhere, no keys means publishing is OFF (null) so a plain `pnpm dev` still starts.
 */
export function loadPublishingConfig(env: Env = process.env): PublishingConfig | null {
  const production = env.NODE_ENV === 'production';
  const keys = env.SOCIAL_TOKEN_ENCRYPTION_KEYS?.trim();
  const mockUrl = env.SOCIAL_MOCK_PROVIDER_URL?.trim();
  if (production && mockUrl) {
    throw new WorkerConfigError('SOCIAL_MOCK_PROVIDER_URL must not be set in production');
  }
  if (!keys) {
    if (production)
      throw new WorkerConfigError('SOCIAL_TOKEN_ENCRYPTION_KEYS is required in production');
    return null;
  }
  let keyring: TokenKeyring;
  try {
    keyring = parseKeyring(keys);
  } catch (e) {
    throw new WorkerConfigError(`SOCIAL_TOKEN_ENCRYPTION_KEYS: ${(e as Error).message}`);
  }
  const adapters = loadRealAdapters(env);
  if (mockUrl) {
    const timeoutMs = int(
      env,
      'SOCIAL_MOCK_PROVIDER_TIMEOUT_MS',
      10_000,
      1,
      MAX_PROVIDER_TIMEOUT_MS,
    );
    adapters.set('mock', new MockProviderAdapter({ baseUrl: mockUrl, timeoutMs }));
  }
  return {
    keyring,
    adapters,
    intervalMs: int(env, 'PUBLISHING_INTERVAL_MS', 5_000, 100, 600_000),
    batchSize: int(env, 'PUBLISHING_BATCH_SIZE', 50, 1, 500),
    metrics: {
      scanIntervalMs: int(env, 'METRICS_SCAN_INTERVAL_MS', 60_000, 100, 3_600_000),
      pullIntervalSeconds: int(env, 'METRICS_PULL_INTERVAL_SECONDS', 3_600, 1, 604_800),
      minGapSeconds: int(env, 'METRICS_MIN_GAP_SECONDS', 300, 0, 86_400),
      lookbackDays: int(env, 'METRICS_LOOKBACK_DAYS', 30, 1, 365),
      batchSize: int(env, 'METRICS_BATCH_SIZE', 20, 1, 500),
    },
    inbox: {
      scanIntervalMs: int(env, 'INBOX_SCAN_INTERVAL_MS', 60_000, 100, 3_600_000),
      pullIntervalSeconds: int(env, 'INBOX_PULL_INTERVAL_SECONDS', 300, 1, 86_400),
      batchSize: int(env, 'INBOX_BATCH_SIZE', 20, 1, 500),
      maxPages: int(env, 'INBOX_MAX_PAGES', 5, 1, 50),
    },
    competitors: {
      scanIntervalMs: int(env, 'COMPETITORS_SCAN_INTERVAL_MS', 60_000, 100, 3_600_000),
      checkIntervalSeconds: int(env, 'COMPETITORS_CHECK_INTERVAL_SECONDS', 21_600, 1, 604_800),
      batchSize: int(env, 'COMPETITORS_BATCH_SIZE', 20, 1, 500),
    },
    stuckAfterSeconds: int(
      env,
      'PUBLISHING_STUCK_AFTER_SECONDS',
      MIN_STUCK_SECONDS,
      MIN_STUCK_SECONDS,
      86_400,
    ),
  };
}
