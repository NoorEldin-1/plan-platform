import { describe, expect, it, vi } from 'vitest';
import {
  createHttpAdminApi,
  destinationHost,
  microsToUsd,
  parseBudget,
  usdToMicros,
} from './admin';
import { OrgApiError, type OrgTransport } from './org';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpAdminApi', () => {
  it('reads and writes settings, flags, the AI policy and the integration status', async () => {
    const { t, request } = transport(200, { items: [], enabled: [] });
    const api = createHttpAdminApi(t);
    await api.updateSettings({ expectedVersion: 2, allowGuestInvites: false });
    expect(request).toHaveBeenCalledWith('PATCH', '/settings', {
      expectedVersion: 2,
      allowGuestInvites: false,
    });
    await api.setFlag('ai', null);
    expect(request).toHaveBeenCalledWith('PATCH', '/settings/feature-flags', {
      flags: { ai: null },
    });
    await api.getIntegrations();
    expect(request).toHaveBeenCalledWith('GET', '/settings/integrations');
    await api.getAiPolicy();
    expect(request).toHaveBeenCalledWith('GET', '/ai/policy');
  });

  it('sends the policy version with the policy body', async () => {
    const { t, request } = transport(200, {});
    const policy = {
      allowedProviders: [],
      allowedModels: [],
      externalProvidersAllowed: false,
      defaultProvider: null,
      defaultModel: null,
      monthlyTokenBudget: null,
      monthlyCostBudgetMicros: null,
      retentionDays: 30,
      redaction: { emails: true, phones: true, tokens: true, customPatterns: [] },
    };
    await createHttpAdminApi(t).putAiPolicy(3, policy);
    expect(request).toHaveBeenCalledWith('PUT', '/ai/policy', { expectedVersion: 3, ...policy });
  });

  it('turns an error body into an OrgApiError with its code and details', async () => {
    const { t } = transport(422, {
      error: { code: 'AI_POLICY_INVALID', message: 'bad', details: { field: 'defaultModel' } },
    });
    const err = await createHttpAdminApi(t)
      .getAiPolicy()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OrgApiError);
    expect(err).toMatchObject({ status: 422, code: 'AI_POLICY_INVALID' });
  });
});

describe('helpers', () => {
  it('parses budgets: blank is unlimited, junk is invalid', () => {
    expect(parseBudget('')).toBeNull();
    expect(parseBudget(' 5000 ')).toBe(5000);
    expect(parseBudget('-1')).toBeUndefined();
    expect(parseBudget('1.5')).toBeUndefined();
    expect(parseBudget('9999999999999')).toBeUndefined();
  });

  it('reads a cost budget in dollars', () => {
    expect(usdToMicros('')).toBeNull();
    expect(usdToMicros(' 20 ')).toBe(20_000_000);
    expect(usdToMicros('12.5')).toBe(12_500_000);
    expect(usdToMicros('0.1')).toBe(100_000);
    for (const bad of ['-1', '1,5', 'ten', '1000001', '1.1234567'])
      expect(usdToMicros(bad), bad).toBeUndefined();
    expect(microsToUsd(20_000_000)).toBe('20');
    expect(microsToUsd(12_500_000)).toBe('12.5');
    expect(microsToUsd(null)).toBe('');
  });

  it('shows only the host of a destination', () => {
    expect(destinationHost('https://hooks.example.com/services/T/B/secret?k=v')).toBe(
      'hooks.example.com',
    );
    expect(destinationHost('not a url')).toBe('');
  });
});
