import { timingSafeEqual, createHash } from 'node:crypto';
import { requireSecret } from '@plan/types';
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

/** Metric names fixed by the Phase 4 contract: dashboards and alert rules depend on them. */
export const METRIC_NAMES = {
  httpRequestsTotal: 'plan_http_requests_total',
  httpRequestDuration: 'plan_http_request_duration_seconds',
  queueOldestJobAge: 'plan_queue_oldest_job_age_seconds',
  publishingJobsStalled: 'plan_publishing_jobs_stalled',
  socialTokenFailures: 'plan_social_token_failures_total',
  automationRuns: 'plan_automation_runs_total',
  aiRequests: 'plan_ai_requests_total',
  /** Failures of the pull-style samplers (queue age, stalled jobs): a stuck gauge must never look healthy. */
  metricsSampleFailures: 'plan_metrics_sample_failures_total',
  /** Written by the backup job as a textfile-collector file (node-exporter), not by an app process. */
  backupLastSuccess: 'plan_backup_last_success_timestamp_seconds',
} as const;

export interface PlanMetrics {
  readonly registry: Registry;
  readonly httpRequests: Counter<'method' | 'route' | 'status'>;
  readonly httpDuration: Histogram<'method' | 'route' | 'status'>;
  readonly queueOldestJobAge: Gauge<'queue'>;
  readonly publishingJobsStalled: Gauge;
  readonly socialTokenFailures: Counter;
  readonly automationRuns: Counter<'status'>;
  readonly aiRequests: Counter<'outcome'>;
  readonly metricsSampleFailures: Counter<'sampler'>;
}

export interface MetricsOptions {
  /** Default Node.js process metrics (CPU, memory, event loop). */
  defaultMetrics?: boolean;
  registry?: Registry;
}

export function createMetrics(options: MetricsOptions = {}): PlanMetrics {
  const registry = options.registry ?? new Registry();
  if (options.defaultMetrics) collectDefaultMetrics({ register: registry });
  return {
    registry,
    httpRequests: new Counter({
      name: METRIC_NAMES.httpRequestsTotal,
      help: 'HTTP requests handled by the API.',
      labelNames: ['method', 'route', 'status'],
      registers: [registry],
    }),
    httpDuration: new Histogram({
      name: METRIC_NAMES.httpRequestDuration,
      help: 'HTTP request duration in seconds.',
      labelNames: ['method', 'route', 'status'],
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [registry],
    }),
    queueOldestJobAge: new Gauge({
      name: METRIC_NAMES.queueOldestJobAge,
      help: 'Age in seconds of the oldest waiting job per queue (0 when empty).',
      labelNames: ['queue'],
      registers: [registry],
    }),
    publishingJobsStalled: new Gauge({
      name: METRIC_NAMES.publishingJobsStalled,
      help: 'Publishing jobs claimed but not finished within the stuck threshold.',
      registers: [registry],
    }),
    socialTokenFailures: new Counter({
      name: METRIC_NAMES.socialTokenFailures,
      help: 'Social account token refresh/authorization failures.',
      registers: [registry],
    }),
    automationRuns: new Counter({
      name: METRIC_NAMES.automationRuns,
      help: 'Automation runs by final status.',
      labelNames: ['status'],
      registers: [registry],
    }),
    aiRequests: new Counter({
      name: METRIC_NAMES.aiRequests,
      help: 'AI gateway requests by outcome.',
      labelNames: ['outcome'],
      registers: [registry],
    }),
    metricsSampleFailures: new Counter({
      name: METRIC_NAMES.metricsSampleFailures,
      help: 'Failed samples of pull-style gauges by sampler.',
      labelNames: ['sampler'],
      registers: [registry],
    }),
  };
}

let shared: PlanMetrics | undefined;

/** Process-wide metrics (one registry per API/worker process); feature code imports this. */
export function getMetrics(): PlanMetrics {
  shared ??= createMetrics({ defaultMetrics: true });
  return shared;
}

export interface HttpMetricsRequest {
  method: string;
  baseUrl?: string;
  path?: string;
  route?: { path?: unknown } | undefined;
}

/** Express-style middleware recording request count and duration on completion. */
export function httpMetricsMiddleware(metrics: PlanMetrics = getMetrics()) {
  return (
    req: HttpMetricsRequest,
    res: { statusCode: number; once(event: 'finish', cb: () => void): unknown },
    next: () => void,
  ): void => {
    if (req.path === '/metrics') return next();
    const start = process.hrtime.bigint();
    res.once('finish', () => {
      const routePath = typeof req.route?.path === 'string' ? req.route.path : undefined;
      // Unmatched requests share one label so scanners cannot blow up the series count.
      const labels = {
        method: req.method,
        route: routePath === undefined ? 'unmatched' : `${req.baseUrl ?? ''}${routePath}`,
        status: String(res.statusCode),
      };
      metrics.httpRequests.inc(labels);
      metrics.httpDuration.observe(labels, Number(process.hrtime.bigint() - start) / 1e9);
    });
    next();
  };
}

export type MetricsAccess = 'ok' | 'disabled' | 'denied';

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

/**
 * `METRICS_TOKEN` for {@link authorizeMetrics}: undefined when it is not set (the endpoint stays closed). Called at
 * startup, so that a token somebody could guess stops a production process instead of guarding its metrics.
 */
export function metricsToken(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  if (!env.METRICS_TOKEN?.trim()) return undefined;
  return requireSecret('METRICS_TOKEN', env.METRICS_TOKEN, {
    production: env.NODE_ENV === 'production',
  });
}

/**
 * `/metrics` is never public: it requires `Authorization: Bearer <METRICS_TOKEN>`. With no token configured the
 * endpoint is disabled (404) rather than open.
 */
export function authorizeMetrics(
  authorization: string | string[] | undefined,
  token: string | undefined,
): MetricsAccess {
  if (!token) return 'disabled';
  const header = Array.isArray(authorization) ? authorization[0] : authorization;
  const presented = header?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!presented) return 'denied';
  return timingSafeEqual(digest(presented), digest(token)) ? 'ok' : 'denied';
}
