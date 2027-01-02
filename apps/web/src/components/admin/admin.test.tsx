// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import type { AiPolicyState, FeatureFlagInfo } from '../../lib/api/admin';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/admin/settings',
}));
vi.mock('../../app/(shell)/admin/settings/actions', () => ({
  updateSettingsAction: vi.fn(),
  setFlagAction: vi.fn(),
  putAiPolicyAction: vi.fn(),
}));
vi.mock('../../app/(shell)/admin/integrations/actions', () => ({
  connectOneOsAction: vi.fn(),
  disconnectOneOsAction: vi.fn(),
}));

import {
  putAiPolicyAction,
  setFlagAction,
  updateSettingsAction,
} from '../../app/(shell)/admin/settings/actions';
import { IntegrationsView } from './integrations-view';
import { AiPolicyCard, FeatureFlagsCard, OrgSettingsCard } from './settings-view';

const wrap = (ui: ReactNode, locale: 'en' | 'ar' = 'en') =>
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === 'en' ? en : ar}
      onError={(e) => {
        throw e;
      }}
    >
      <ToastProvider>
        <ConfirmProvider>{ui}</ConfirmProvider>
      </ToastProvider>
    </NextIntlClientProvider>,
  );

const flags: FeatureFlagInfo[] = [
  { key: 'automation', enabled: true, defaultEnabled: true, overridden: false },
  { key: 'ai.external_providers', enabled: false, defaultEnabled: false, overridden: false },
];

const policyState: AiPolicyState = {
  policy: {
    allowedProviders: [],
    allowedModels: [],
    externalProvidersAllowed: false,
    defaultProvider: null,
    defaultModel: null,
    monthlyTokenBudget: null,
    monthlyCostBudgetMicros: null,
    retentionDays: 30,
    redaction: { emails: true, phones: true, tokens: true, customPatterns: [] },
  },
  version: 2,
  updatedAt: null,
  providers: [
    { id: 'mock', kind: 'local', chatModels: ['m1'], embeddingModel: null, default: true },
  ],
};

beforeEach(() => vi.clearAllMocks());

describe('feature flags card', () => {
  it('asks for confirmation and only then switches the flag', async () => {
    vi.mocked(setFlagAction).mockResolvedValue({ ok: true, data: { flags, enabled: [] } });
    const user = userEvent.setup();
    wrap(<FeatureFlagsCard flags={flags} />);
    await user.click(screen.getByRole('switch', { name: 'Automation' }));
    expect(await screen.findByText('Turn off Automation?')).toBeTruthy();
    expect(setFlagAction).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(setFlagAction).toHaveBeenCalledWith('automation', false));
  });

  it('cancelling the confirmation changes nothing', async () => {
    const user = userEvent.setup();
    wrap(<FeatureFlagsCard flags={flags} />);
    await user.click(screen.getByRole('switch', { name: 'External AI providers' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(setFlagAction).not.toHaveBeenCalled();
  });
});

describe('organization settings card', () => {
  it('validates the email and the hour before calling the API', async () => {
    const user = userEvent.setup();
    wrap(
      <OrgSettingsCard
        settings={{
          supportEmail: null,
          notificationDigestHour: 8,
          allowGuestInvites: true,
          chatRetentionDays: null,
          version: 0,
          updatedAt: null,
        }}
      />,
    );
    await user.type(screen.getByLabelText('Support email'), 'nope');
    await user.clear(screen.getByLabelText(/Daily summary hour/));
    await user.type(screen.getByLabelText(/Daily summary hour/), '30');
    await user.type(screen.getByLabelText(/Keep chat messages/), '7');
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(screen.getByText('Enter 30 to 3650 days, or leave empty.')).toBeTruthy();
    expect(await screen.findByText('Enter a valid email address.')).toBeTruthy();
    expect(screen.getByText('Enter a whole number from 0 to 23.')).toBeTruthy();
    expect(updateSettingsAction).not.toHaveBeenCalled();
  });
});

describe('AI policy card', () => {
  it('shows validation errors and does not call the API', async () => {
    const user = userEvent.setup();
    wrap(<AiPolicyCard state={policyState} usage={null} />);
    await user.type(screen.getByLabelText('Monthly token budget'), '12x');
    await user.clear(screen.getByLabelText('Keep prompts and outputs (days)'));
    await user.type(screen.getByLabelText('Keep prompts and outputs (days)'), '9999');
    await user.click(screen.getByRole('button', { name: 'Save policy' }));
    expect(await screen.findAllByText('Enter a whole number or leave empty.')).toHaveLength(1);
    expect(screen.getByText('Enter a whole number from 0 to 3650.')).toBeTruthy();
    expect(putAiPolicyAction).not.toHaveBeenCalled();
  });

  it('saves with the version read and the typed values', async () => {
    vi.mocked(putAiPolicyAction).mockResolvedValue({ ok: true, data: policyState });
    const user = userEvent.setup();
    wrap(<AiPolicyCard state={policyState} usage={null} />);
    await user.type(screen.getByLabelText('Monthly token budget'), '5000');
    await user.type(screen.getByLabelText('Monthly cost budget (USD)'), '12.5');
    await user.click(screen.getByRole('button', { name: 'Save policy' }));
    await waitFor(() => expect(putAiPolicyAction).toHaveBeenCalled());
    const [version, values] = vi.mocked(putAiPolicyAction).mock.calls[0]!;
    expect(version).toBe(2);
    expect(values).toMatchObject({
      monthlyTokenBudget: 5000,
      monthlyCostBudgetMicros: 12_500_000,
      retentionDays: 30,
    });
  });

  it('shows a server-side policy error next to the form', async () => {
    vi.mocked(putAiPolicyAction).mockResolvedValue({
      ok: false,
      error: { status: 422, code: 'AI_POLICY_INVALID', message: 'x', details: { field: 'other' } },
    });
    const user = userEvent.setup();
    wrap(<AiPolicyCard state={policyState} usage={null} />);
    await user.click(screen.getByRole('button', { name: 'Save policy' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});

describe('integrations view', () => {
  it('labels test mode and never invents an owner', () => {
    wrap(
      <IntegrationsView
        data={{
          items: [
            { id: 'email', state: 'test_mode', owner: null, details: {} },
            { id: 'backup', state: 'not_configured', owner: 'Dana', details: {} },
          ],
          hooks: null,
          destinations: null,
          providers: [],
          accounts: [],
          automationOn: true,
          oneOs: null,
        }}
      />,
      'ar',
    );
    expect(screen.getByTestId('state-email').textContent).toBe('وضع الاختبار');
    expect(screen.getByText('غير معيّن')).toBeTruthy();
    expect(screen.getByText('Dana')).toBeTruthy();
  });
});
