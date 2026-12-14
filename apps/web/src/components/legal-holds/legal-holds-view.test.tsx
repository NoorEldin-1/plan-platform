// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@plan/ui';
import en from '../../../messages/en.json';
import ar from '../../../messages/ar.json';
import type { LegalHold } from '../../lib/api/legal-holds';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/admin/legal-holds',
}));
vi.mock('../../app/(shell)/admin/legal-holds/actions', () => ({
  placeLegalHoldAction: vi.fn(),
  releaseLegalHoldAction: vi.fn(),
}));

import {
  placeLegalHoldAction,
  releaseLegalHoldAction,
} from '../../app/(shell)/admin/legal-holds/actions';
import { LegalHoldsView } from './legal-holds-view';

const hold = (over: Partial<LegalHold> = {}): LegalHold => ({
  id: 'h1',
  scope: 'project',
  subject: { id: 'p1', label: 'Website', detail: 'WEB' },
  reason: 'Litigation 17',
  status: 'active',
  placedAt: '2026-12-01T10:00:00Z',
  placedByMembershipId: 'm1',
  releasedAt: null,
  releaseReason: null,
  version: 1,
  ...over,
});

const projects = [{ id: 'p1', label: 'WEB Website' }];
const users = [{ id: 'u1', label: 'Sara (sara@x.test)' }];

const ui = (holds: LegalHold[], locale: 'en' | 'ar' = 'en') =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : ar}>
      <ToastProvider>
        <LegalHoldsView holds={holds} projects={projects} users={users} />
      </ToastProvider>
    </NextIntlClientProvider>,
  );

beforeEach(() => vi.clearAllMocks());

describe('LegalHoldsView', () => {
  it('lists the active holds with their subject and reason, and hides released ones by default', () => {
    ui([
      hold(),
      hold({
        id: 'h2',
        status: 'released',
        releasedAt: '2026-12-05T10:00:00Z',
        releaseReason: 'closed',
        subject: { id: 'p2', label: 'Old', detail: 'OLD' },
      }),
    ]);
    const rows = screen.getAllByTestId('hold-row');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('Website');
    expect(rows[0]).toHaveTextContent('Litigation 17');
    expect(rows[0]).toHaveTextContent('Active');
  });

  it('shows the empty state when nothing is held', () => {
    ui([]);
    expect(screen.getByText('No legal holds')).toBeInTheDocument();
  });

  it('asks for a subject and a reason before placing a hold', async () => {
    const user = userEvent.setup();
    ui([]);
    await user.click(screen.getByRole('button', { name: 'Place hold' }));
    expect(await screen.findByText('Choose what to hold.')).toBeInTheDocument();
    expect(placeLegalHoldAction).not.toHaveBeenCalled();
  });

  it('places a project hold and refreshes', async () => {
    vi.mocked(placeLegalHoldAction).mockResolvedValue({ ok: true, data: hold() });
    const user = userEvent.setup();
    ui([]);
    await user.click(screen.getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: 'WEB Website' }));
    await user.type(screen.getByLabelText(/Reason/), 'Subpoena');
    await user.click(screen.getByRole('button', { name: 'Place hold' }));
    await waitFor(() =>
      expect(placeLegalHoldAction).toHaveBeenCalledWith({
        scope: 'project',
        projectId: 'p1',
        reason: 'Subpoena',
      }),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('says so when the data is already held', async () => {
    vi.mocked(placeLegalHoldAction).mockResolvedValue({
      ok: false,
      error: { status: 409, code: 'LEGAL_HOLD_ALREADY_PLACED', message: 'x' },
    });
    const user = userEvent.setup();
    ui([]);
    await user.click(screen.getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: 'WEB Website' }));
    await user.type(screen.getByLabelText(/Reason/), 'again');
    await user.click(screen.getByRole('button', { name: 'Place hold' }));
    expect(await screen.findByText('This data is already under a legal hold.')).toBeInTheDocument();
  });

  it('releases a hold only with a reason, sending the version it saw', async () => {
    vi.mocked(releaseLegalHoldAction).mockResolvedValue({
      ok: true,
      data: hold({ status: 'released' }),
    });
    const user = userEvent.setup();
    ui([hold({ version: 4 })]);
    const row = screen.getByTestId('hold-row');
    await user.click(within(row).getByRole('button', { name: 'Release' }));
    const confirm = within(row).getByRole('button', { name: 'Release hold' });
    expect(confirm).toBeDisabled();
    await user.type(within(row).getByLabelText('Reason for releasing'), 'Case closed');
    await user.click(confirm);
    await waitFor(() =>
      expect(releaseLegalHoldAction).toHaveBeenCalledWith('h1', 4, 'Case closed'),
    );
  });

  it('renders in Arabic', () => {
    ui([hold()], 'ar');
    expect(screen.getByRole('button', { name: 'فك الحجز' })).toBeInTheDocument();
  });
});
