import { FEATURE_FLAG_KEYS } from '@plan/types';

/**
 * Read-only readiness of the platform integrations (task 4.6b). A pure function of the process environment, so it
 * is unit-testable and can never leak a secret by accident: only booleans, counts and enumerations
 * are ever copied (never a host name either: it would expose platform topology to tenants) into the answer (never a URL, key, token, password, path or any credential).
 */
export const INTEGRATION_IDS = [
  'email',
  'social',
  'ai_gateway',
  'search',
  'webhooks',
  'storage',
  'monitoring',
  'backup',
] as const;
export type IntegrationId = (typeof INTEGRATION_IDS)[number];

/** configured: credentials present, not verified live. test_mode: a local double. active: built in and serving. */
export type IntegrationState = 'active' | 'configured' | 'test_mode' | 'not_configured';

export type DetailValue = string | number | boolean | null;

export interface IntegrationStatusDto {
  id: IntegrationId;
  state: IntegrationState;
  /** The named owner (`INTEGRATION_OWNER_<ID>`), null when nobody is named yet. */
  owner: string | null;
  details: Record<string, DetailValue>;
}

export interface IntegrationsDto {
  items: IntegrationStatusDto[];
  /** Which feature flags are on for this organization (the integrations that depend on one). */
  features: Record<string, boolean>;
}

type Env = Record<string, string | undefined>;

const SOCIAL_PROVIDERS = [
  'FACEBOOK',
  'INSTAGRAM',
  'LINKEDIN',
  'TIKTOK',
  'X',
  'YOUTUBE',
  'THREADS',
  'PINTEREST',
  'GOOGLE_BUSINESS',
] as const;

const set = (env: Env, key: string): boolean => (env[key]?.trim() ?? '') !== '';

/** The bare host of a URL or host string, lowercased; null when it cannot be parsed. Never a path, port or userinfo. */
export function bareHost(raw: string | undefined): string | null {
  const v = raw?.trim();
  if (!v) return null;
  try {
    return new URL(v.includes('://') ? v : `http://${v}`).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/** Whether a configured endpoint uses TLS (the scheme only; the address itself is never returned). */
export function isTls(raw: string | undefined): boolean {
  return /^https:\/\//i.test(raw?.trim() ?? '');
}

/** Local doubles: loopback, `.local`/`.internal`, and bare compose service names (a host without a dot). */
export function isLocalHost(host: string | null): boolean {
  if (!host) return false;
  return (
    host === 'localhost' ||
    host.startsWith('127.') ||
    host === '[::1]' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost') ||
    !host.includes('.')
  );
}

function email(env: Env): Pick<IntegrationStatusDto, 'state' | 'details'> {
  const host = bareHost(env.SMTP_HOST);
  if (!host)
    return {
      state: 'not_configured',
      details: { transport: 'none', from: set(env, 'EMAIL_FROM') },
    };
  return {
    state: isLocalHost(host) ? 'test_mode' : 'configured',
    details: {
      transport: 'smtp',
      authenticated: set(env, 'SMTP_USER') && set(env, 'SMTP_PASSWORD'),
      secure: env.SMTP_SECURE === 'true',
      senderSet: set(env, 'EMAIL_FROM'),
    },
  };
}

function social(env: Env): Pick<IntegrationStatusDto, 'state' | 'details'> {
  const real = SOCIAL_PROVIDERS.filter(
    (p) => set(env, `SOCIAL_${p}_CLIENT_ID`) && set(env, `SOCIAL_${p}_CLIENT_SECRET`),
  );
  const mock = set(env, 'SOCIAL_MOCK_PROVIDER_URL');
  const keys = set(env, 'SOCIAL_TOKEN_ENCRYPTION_KEYS');
  const state: IntegrationState = !keys
    ? 'not_configured'
    : real.length > 0
      ? 'configured'
      : mock
        ? 'test_mode'
        : 'not_configured';
  return {
    state,
    details: {
      tokenKeysSet: keys,
      realProviders: real.length,
      providers: real.map((p) => p.toLowerCase()).join(',') || null,
      mockProvider: mock,
    },
  };
}

function aiGateway(env: Env): Pick<IntegrationStatusDto, 'state' | 'details'> {
  const external = set(env, 'AI_OPENAI_API_KEY');
  const local = set(env, 'AI_OLLAMA_URL');
  const mock = set(env, 'AI_MOCK_URL') || env.AI_MOCK_INPROCESS === 'true';
  const state: IntegrationState =
    external || local ? 'configured' : mock ? 'test_mode' : 'not_configured';
  return {
    state,
    details: {
      externalProvider: external,
      localProvider: local,
      mockProvider: mock,
      defaultProvider: /^[a-z0-9._-]{1,64}$/.test(env.AI_DEFAULT_PROVIDER ?? '')
        ? (env.AI_DEFAULT_PROVIDER as string)
        : null,
    },
  };
}

function search(
  env: Env,
  features: Record<string, boolean>,
): Pick<IntegrationStatusDto, 'state' | 'details'> {
  const host = bareHost(env.MEILISEARCH_URL);
  return {
    state: host ? (isLocalHost(host) ? 'test_mode' : 'configured') : 'not_configured',
    details: {
      tls: isTls(env.MEILISEARCH_URL),
      apiKeySet: set(env, 'MEILISEARCH_API_KEY'),
      flagEnabled: features['search.meilisearch'] === true,
    },
  };
}

function webhooks(
  env: Env,
  features: Record<string, boolean>,
): Pick<IntegrationStatusDto, 'state' | 'details'> {
  const rate = Number(env.WEBHOOK_RATE_LIMIT_PER_MINUTE);
  return {
    state: features.automation === true ? 'active' : 'not_configured',
    details: {
      featureEnabled: features.automation === true,
      ratePerMinute: Number.isInteger(rate) && rate > 0 ? rate : null,
    },
  };
}

function storage(env: Env): Pick<IntegrationStatusDto, 'state' | 'details'> {
  const host = bareHost(env.S3_ENDPOINT);
  const complete =
    host !== null &&
    set(env, 'S3_BUCKET') &&
    set(env, 'S3_ACCESS_KEY') &&
    set(env, 'S3_SECRET_KEY');
  return {
    state: !complete ? 'not_configured' : isLocalHost(host) ? 'test_mode' : 'configured',
    details: {
      tls: isTls(env.S3_ENDPOINT),
      bucketSet: set(env, 'S3_BUCKET'),
      credentialsSet: set(env, 'S3_ACCESS_KEY') && set(env, 'S3_SECRET_KEY'),
    },
  };
}

function monitoring(env: Env): Pick<IntegrationStatusDto, 'state' | 'details'> {
  const routes =
    Number(set(env, 'ALERT_ROUTE_EMAIL')) + Number(set(env, 'ALERT_ROUTE_WEBHOOK_URL'));
  return {
    state: routes > 0 ? 'configured' : 'not_configured',
    details: {
      alertRoutes: routes,
      metricsTokenSet: set(env, 'METRICS_TOKEN'),
      tracingExporterSet:
        env.OTEL_SDK_DISABLED !== 'true' &&
        (set(env, 'OTEL_EXPORTER_OTLP_ENDPOINT') || set(env, 'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT')),
    },
  };
}

function backup(env: Env): Pick<IntegrationStatusDto, 'state' | 'details'> {
  const dest = env.BACKUP_DESTINATION?.trim() ?? '';
  if (!dest) return { state: 'not_configured', details: { destination: 'none' } };
  const remote = /^[a-z][a-z0-9+.-]*:\/\//i.test(dest);
  const age = Number(env.BACKUP_MAX_AGE_HOURS);
  const cron = env.BACKUP_SCHEDULE_CRON?.trim() ?? '';
  return {
    state: remote ? 'configured' : 'test_mode',
    details: {
      destination: remote ? 'remote' : 'local',
      scheduleSet: cron !== '',
      maxAgeHours: Number.isInteger(age) && age > 0 ? age : null,
    },
  };
}

/** `INTEGRATION_OWNER_<ID>`: a person's name or a role, 1-80 printable characters; anything else counts as unset. */
export function ownerOf(env: Env, id: IntegrationId): string | null {
  const v = env[`INTEGRATION_OWNER_${id.toUpperCase()}`]?.trim();
  return v && v.length <= 80 && !/[\p{Cc}]/u.test(v) ? v : null;
}

export function buildIntegrationStatus(env: Env, enabledFlags: readonly string[]): IntegrationsDto {
  const features: Record<string, boolean> = Object.fromEntries(
    FEATURE_FLAG_KEYS.map((k) => [k, enabledFlags.includes(k)]),
  );
  const parts: Record<IntegrationId, Pick<IntegrationStatusDto, 'state' | 'details'>> = {
    email: email(env),
    social: social(env),
    ai_gateway: aiGateway(env),
    search: search(env, features),
    webhooks: webhooks(env, features),
    storage: storage(env),
    monitoring: monitoring(env),
    backup: backup(env),
  };
  return {
    items: INTEGRATION_IDS.map((id) => ({ id, owner: ownerOf(env, id), ...parts[id] })),
    features,
  };
}
