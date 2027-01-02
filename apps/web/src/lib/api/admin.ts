/**
 * API client for the admin settings and integrations screens (task 4.6b). Pure module over the injected transport
 * (unit-testable); server wiring is `admin.server.ts`. The API re-checks every permission: the UI only shapes itself.
 */
import type { FeatureFlagKey } from '@plan/types';
import type { OrgTransport } from './org';
import { makeCall } from './rest';

export interface TenantSettings {
  supportEmail: string | null;
  notificationDigestHour: number;
  allowGuestInvites: boolean;
  /** Chat messages older than this many days are deleted; null keeps them. */
  chatRetentionDays: number | null;
  version: number;
  updatedAt: string | null;
}

export interface TenantSettingsInput {
  expectedVersion: number;
  supportEmail?: string | null;
  notificationDigestHour?: number;
  allowGuestInvites?: boolean;
  chatRetentionDays?: number | null;
}

export interface FeatureFlagInfo {
  key: FeatureFlagKey;
  enabled: boolean;
  defaultEnabled: boolean;
  overridden: boolean;
}

export interface FeatureFlagsState {
  flags: FeatureFlagInfo[];
  enabled: FeatureFlagKey[];
}

export interface RedactionPattern {
  name: string;
  pattern: string;
}

export interface AiPolicyValues {
  allowedProviders: string[];
  allowedModels: string[];
  externalProvidersAllowed: boolean;
  defaultProvider: string | null;
  defaultModel: string | null;
  monthlyTokenBudget: number | null;
  monthlyCostBudgetMicros: number | null;
  retentionDays: number;
  redaction: {
    emails: boolean;
    phones: boolean;
    tokens: boolean;
    customPatterns: RedactionPattern[];
  };
}

export interface AiProviderInfo {
  id: string;
  kind: 'local' | 'external';
  chatModels: string[];
  embeddingModel: string | null;
  default: boolean;
}

export interface AiPolicyState {
  policy: AiPolicyValues;
  version: number | null;
  updatedAt: string | null;
  providers: AiProviderInfo[];
}

export interface AiUsageSummary {
  period: { start: string; end: string };
  tokensUsed: number;
  costMicrosUsed: number;
  monthlyTokenBudget: number | null;
  monthlyCostBudgetMicros: number | null;
}

export type IntegrationId =
  'email' | 'social' | 'ai_gateway' | 'search' | 'webhooks' | 'storage' | 'monitoring' | 'backup';
export type IntegrationState = 'active' | 'configured' | 'test_mode' | 'not_configured';

export interface IntegrationStatus {
  id: IntegrationId;
  state: IntegrationState;
  owner: string | null;
  details: Record<string, string | number | boolean | null>;
}

export interface IntegrationsStatus {
  items: IntegrationStatus[];
  features: Record<string, boolean>;
}

export interface WebhookHook {
  id: string;
  name: string;
  enabled: boolean;
  path: string;
  rotatedAt: string | null;
  createdAt: string;
}

export interface WebhookDestination {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  approvedAt: string;
}

export interface AdminApi {
  getSettings(): Promise<TenantSettings>;
  updateSettings(input: TenantSettingsInput): Promise<TenantSettings>;
  getFlags(): Promise<FeatureFlagsState>;
  /** `true`/`false` overrides the default, `null` clears the override. */
  setFlag(key: FeatureFlagKey, value: boolean | null): Promise<FeatureFlagsState>;
  getAiPolicy(): Promise<AiPolicyState>;
  putAiPolicy(expectedVersion: number | null, policy: AiPolicyValues): Promise<AiPolicyState>;
  getAiUsage(): Promise<AiUsageSummary>;
  getIntegrations(): Promise<IntegrationsStatus>;
  listHooks(): Promise<WebhookHook[]>;
  listDestinations(): Promise<WebhookDestination[]>;
}

export function createHttpAdminApi(transport: OrgTransport): AdminApi {
  const call = makeCall(transport);
  return {
    getSettings: () => call('GET', '/settings'),
    updateSettings: (input) => call('PATCH', '/settings', input),
    getFlags: async () => {
      const r = await call<{ flags?: FeatureFlagInfo[]; enabled: FeatureFlagKey[] }>(
        'GET',
        '/settings/feature-flags',
      );
      return { flags: r.flags ?? [], enabled: r.enabled };
    },
    setFlag: async (key, value) => {
      const r = await call<{ flags?: FeatureFlagInfo[]; enabled: FeatureFlagKey[] }>(
        'PATCH',
        '/settings/feature-flags',
        { flags: { [key]: value } },
      );
      return { flags: r.flags ?? [], enabled: r.enabled };
    },
    getAiPolicy: () => call('GET', '/ai/policy'),
    putAiPolicy: (expectedVersion, policy) =>
      call('PUT', '/ai/policy', { expectedVersion, ...policy }),
    getAiUsage: () => call('GET', '/ai/usage?limit=1'),
    getIntegrations: () => call('GET', '/settings/integrations'),
    listHooks: async () => (await call<{ items: WebhookHook[] }>('GET', '/automation/hooks')).items,
    listDestinations: async () =>
      (await call<{ items: WebhookDestination[] }>('GET', '/automation/destinations')).items,
  };
}

/** The host of a destination URL: the page never shows the path or query (they can carry tokens). */
export function destinationHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

export const STATE_TONE: Record<IntegrationState, 'green' | 'blue' | 'amber' | 'gray'> = {
  active: 'green',
  configured: 'blue',
  test_mode: 'amber',
  not_configured: 'gray',
};

/** A cost budget is stored in millionths of a dollar and typed in dollars. */
export const microsToUsd = (micros: number | null): string =>
  micros === null ? '' : String(micros / 1_000_000);

/** Parses a cost budget in dollars: blank = unlimited (null), at most a million; `undefined` = invalid. */
export function usdToMicros(raw: string): number | null | undefined {
  const v = raw.trim();
  if (v === '') return null;
  if (!/^\d{1,7}(\.\d{1,6})?$/.test(v)) return undefined;
  const micros = Math.round(Number(v) * 1_000_000);
  return micros <= 1_000_000_000_000 ? micros : undefined;
}

/** Parses a budget field: blank = unlimited (null), otherwise a whole number in range; `undefined` = invalid. */
export function parseBudget(raw: string): number | null | undefined {
  const v = raw.trim();
  if (v === '') return null;
  if (!/^\d{1,13}$/.test(v)) return undefined;
  const n = Number(v);
  return n <= 1_000_000_000_000 ? n : undefined;
}
