export const REALTIME_CONFIG = Symbol.for('plan:realtime-config');

export interface RealtimeConfig {
  /** Valkey for cross-process fan-out (worker -> API, API -> API). Without it events stay in this process. */
  valkeyUrl: string | undefined;
  /** Browser origins allowed to open a socket (same list as the REST API's CORS). */
  allowedOrigins: string[];
  /** Socket.IO endpoint path. */
  path: string;
  /** Concurrent sockets per user and organization (older ones are dropped beyond this). */
  maxSocketsPerUser: number;
  /** How often a connected socket is re-checked, should an immediate check (see RealtimeService) have been missed. */
  revalidateSeconds: number;
}

export const REALTIME_PATH = '/realtime';
const MAX_PRODUCTION_REVALIDATE_SECONDS = 120;

/** `ALLOWED_ORIGINS` (comma separated) and `VALKEY_URL`; both optional (see {@link RealtimeConfig}). */
export function loadRealtimeConfig(env: NodeJS.ProcessEnv = process.env): RealtimeConfig {
  const origins = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  for (const origin of origins) {
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      throw new Error(`ALLOWED_ORIGINS entry is not an absolute URL: ${origin}`);
    }
    if (url.origin !== origin)
      throw new Error(`ALLOWED_ORIGINS entries must be bare origins: ${origin}`);
  }
  const max = Number(env.REALTIME_MAX_SOCKETS_PER_USER ?? 10);
  if (!Number.isInteger(max) || max < 1 || max > 100) {
    throw new Error('REALTIME_MAX_SOCKETS_PER_USER must be an integer between 1 and 100');
  }
  const revalidate = Number(env.REALTIME_REVALIDATE_SECONDS ?? 60);
  if (!Number.isInteger(revalidate) || revalidate < 1 || revalidate > 3600) {
    throw new Error('REALTIME_REVALIDATE_SECONDS must be an integer between 1 and 3600');
  }
  // The backstop of an access change that did not reach this instance: in production it may not be hours away.
  if (env.NODE_ENV === 'production' && revalidate > MAX_PRODUCTION_REVALIDATE_SECONDS) {
    throw new Error(
      `REALTIME_REVALIDATE_SECONDS must be at most ${MAX_PRODUCTION_REVALIDATE_SECONDS} in production`,
    );
  }
  return {
    valkeyUrl: env.VALKEY_URL?.trim() || undefined,
    allowedOrigins: origins,
    path: REALTIME_PATH,
    maxSocketsPerUser: max,
    revalidateSeconds: revalidate,
  };
}
