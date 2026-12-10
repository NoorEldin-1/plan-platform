import { Logger } from '@nestjs/common';

/** One dependency the API cannot serve traffic without. */
export interface ReadinessProbe {
  name: string;
  /** Resolves when the dependency answers; rejects (or never settles within the budget) when it does not. */
  check(): Promise<void>;
}

export interface ReadinessCheck {
  name: string;
  status: 'ok' | 'fail';
}

export interface ReadinessReport {
  status: 'ready' | 'not_ready';
  checks: ReadinessCheck[];
}

/** Budget of one probe. A dependency that does not answer within it counts as down (the orchestrator polls again). */
export const PROBE_TIMEOUT_MS = 2000;

const withTimeout = async (promise: Promise<unknown>, ms: number, what: string): Promise<void> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} did not answer within ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/**
 * Runs every probe concurrently and reports which ones failed. The failure reason is logged, never returned:
 * it can carry connection strings and the endpoint is public.
 */
export async function runReadiness(
  probes: readonly ReadinessProbe[],
  logger: Pick<Logger, 'warn'> = new Logger('Readiness'),
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<ReadinessReport> {
  const checks = await Promise.all(
    probes.map(async (probe): Promise<ReadinessCheck> => {
      try {
        await withTimeout(probe.check(), timeoutMs, probe.name);
        return { name: probe.name, status: 'ok' };
      } catch (error) {
        logger.warn(
          `readiness check "${probe.name}" failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        return { name: probe.name, status: 'fail' };
      }
    }),
  );
  return { status: checks.every((c) => c.status === 'ok') ? 'ready' : 'not_ready', checks };
}
