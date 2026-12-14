// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import en from '../../../messages/en.json';
import ar from '../../../messages/ar.json';
import type { Competitor, CompetitorProvider } from '../../lib/api/studio-competitors';
import { SessionProvider } from '../../lib/session-context';
import type { Session } from '../../lib/session-model';

const refresh = vi.fn();
const replace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, replace, push: vi.fn() }),
  usePathname: () => '/studio/competitors',
}));
vi.mock('../../app/(shell)/studio/competitors/actions', () => ({
  followCompetitorAction: vi.fn(),
  archiveCompetitorAction: vi.fn(),
}));

import {
  archiveCompetitorAction,
  followCompetitorAction,
} from '../../app/(shell)/studio/competitors/actions';
import { fakeInstances } from '../../test/echarts-fake';
import { StudioCompetitorsView } from './studio-competitors-view';

const session = (permissions: string[]): Session => ({
  mock: true,
  user: { id: 'u', name: 'Me', email: 'me@x.test', title: '', initials: 'ME', color: '#000' },
  organization: {
    id: 'o',
    name: 'Org',
    initials: 'O',
    color: '#000',
    members: 1,
    status: 'active',
    roleLabel: 'Owner',
  },
  organizations: [],
  role: 'owner',
  roleLabel: 'Owner',
  roles: [],
  permissions,
  featureFlags: [],
});

const wrap = (permissions: string[], ui: ReactNode, locale: 'en' | 'ar' = 'en') =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : ar}>
      <SessionProvider session={session(permissions)}>
        <ToastProvider>
          <ConfirmProvider>{ui}</ConfirmProvider>
        </ToastProvider>
      </SessionProvider>
    </NextIntlClientProvider>,
  );

const snap = (followers: number | null) => ({
  collectedAt: '2026-12-01T00:00:00Z',
  followers,
  mediaCount: 40,
  avgLikes: 25,
  avgComments: 4,
  sampledPosts: 10,
});

const competitor = (over: Partial<Competitor> = {}): Competitor => ({
  id: 'c1',
  brandId: 'b1',
  provider: 'instagram',
  handle: 'rival',
  displayName: 'Rival Co',
  status: 'active',
  lastCheckedAt: '2026-12-01T00:00:00Z',
  nextCheckAt: '2026-12-01T06:00:00Z',
  lastStatus: 'ok',
  lastErrorCode: null,
  latest: snap(1200),
  previous: snap(1150),
  version: 2,
  ...over,
});

const providers: CompetitorProvider[] = [
  { provider: 'instagram', trackable: true, reason: null, accountTypes: [] },
  { provider: 'tiktok', trackable: false, reason: 'no_public_api', accountTypes: [] },
];
const brands = [{ id: 'b1', name: 'Acme' }];
const MANAGE = ['social.read', 'social.manage_brand'];

beforeEach(() => vi.clearAllMocks());

describe('StudioCompetitorsView', () => {
  it('draws the follower history oldest first and asks for the trend with the button', async () => {
    const user = userEvent.setup();
    const history = [snap(1200), snap(1150), snap(null), snap(1000)].map((h, i) => ({
      ...h,
      collectedAt: `2026-12-0${4 - i}T00:00:00Z`,
    }));
    wrap(
      MANAGE,
      <StudioCompetitorsView
        competitors={[competitor()]}
        providers={providers}
        brands={brands}
        brandId=""
        trend={{ ...competitor(), history }}
      />,
    );
    await waitFor(() => expect(fakeInstances).toHaveLength(1));
    const option = fakeInstances[0]!.options[0] as { series: { data: number[] }[] };
    expect(option.series[0]!.data).toEqual([1000, 1150, 1200]);
    await user.click(screen.getByRole('button', { name: 'Trend' }));
    // the trend is already shown: the button toggles it off
    expect(replace).toHaveBeenCalledWith('?');
  });

  it('explains that one reading is not a trend', () => {
    wrap(
      MANAGE,
      <StudioCompetitorsView
        competitors={[competitor()]}
        providers={providers}
        brands={brands}
        brandId=""
        trend={{ ...competitor(), history: [snap(1200)] }}
      />,
    );
    expect(
      screen.getByText('The trend appears once the account has been read twice.'),
    ).toBeInTheDocument();
    expect(fakeInstances).toHaveLength(0);
  });

  it('shows followers, the change since the last reading and the check status', () => {
    wrap(
      MANAGE,
      <StudioCompetitorsView
        competitors={[competitor()]}
        providers={providers}
        brands={brands}
        brandId=""
      />,
    );
    const row = screen.getByTestId('competitor-row');
    expect(within(row).getByTestId('competitor-followers')).toHaveTextContent('1,200');
    expect(within(row).getByTestId('competitor-change')).toHaveTextContent('+50');
    expect(within(row).getByText('Up to date')).toBeInTheDocument();
    expect(within(row).getByText('Acme')).toBeInTheDocument();
  });

  it('explains a waiting competitor and one with no reading yet', () => {
    wrap(
      MANAGE,
      <StudioCompetitorsView
        competitors={[competitor({ latest: null, previous: null, lastStatus: 'no_account' })]}
        providers={providers}
        brands={brands}
        brandId=""
      />,
    );
    expect(screen.getByTestId('competitor-change')).toHaveTextContent('—');
    expect(screen.getByText('No connected account to read with')).toBeInTheDocument();
  });

  it('shows the empty state', () => {
    wrap(
      MANAGE,
      <StudioCompetitorsView competitors={[]} providers={providers} brands={brands} brandId="" />,
    );
    expect(screen.getByText('No competitors followed yet')).toBeInTheDocument();
  });

  it('hides the follow form and the stop button without brand management', () => {
    wrap(
      ['social.read'],
      <StudioCompetitorsView
        competitors={[competitor()]}
        providers={providers}
        brands={brands}
        brandId=""
      />,
    );
    expect(screen.queryByTestId('competitor-form')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stop following' })).toBeNull();
  });

  it('rejects a bad handle without calling the API, then follows a good one', async () => {
    vi.mocked(followCompetitorAction).mockResolvedValue({ ok: true, data: competitor() });
    const user = userEvent.setup();
    wrap(
      MANAGE,
      <StudioCompetitorsView competitors={[]} providers={providers} brands={brands} brandId="" />,
    );
    const input = screen.getByLabelText(/Account handle/);
    await user.type(input, 'has space');
    await user.click(screen.getByRole('button', { name: 'Follow' }));
    expect(
      await screen.findByText('Enter a valid handle, for example brandname.'),
    ).toBeInTheDocument();
    expect(followCompetitorAction).not.toHaveBeenCalled();
    await user.clear(input);
    await user.type(input, '@rival');
    await user.click(screen.getByRole('button', { name: 'Follow' }));
    await waitFor(() =>
      expect(followCompetitorAction).toHaveBeenCalledWith({
        brandId: 'b1',
        provider: 'instagram',
        handle: '@rival',
      }),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('says so when the brand already follows the account', async () => {
    vi.mocked(followCompetitorAction).mockResolvedValue({
      ok: false,
      error: { status: 409, code: 'COMPETITOR_ALREADY_TRACKED', message: 'x' },
    });
    const user = userEvent.setup();
    wrap(
      MANAGE,
      <StudioCompetitorsView competitors={[]} providers={providers} brands={brands} brandId="" />,
    );
    await user.type(screen.getByLabelText(/Account handle/), 'rival');
    await user.click(screen.getByRole('button', { name: 'Follow' }));
    expect(await screen.findByText('This brand already follows that account.')).toBeInTheDocument();
  });

  it('stops following with the version it saw', async () => {
    vi.mocked(archiveCompetitorAction).mockResolvedValue({ ok: true, data: competitor() });
    const user = userEvent.setup();
    wrap(
      MANAGE,
      <StudioCompetitorsView
        competitors={[competitor()]}
        providers={providers}
        brands={brands}
        brandId=""
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Stop following' }));
    expect(archiveCompetitorAction).toHaveBeenCalledWith('c1', 2);
  });

  it('renders in Arabic', () => {
    wrap(
      MANAGE,
      <StudioCompetitorsView
        competitors={[competitor()]}
        providers={providers}
        brands={brands}
        brandId=""
      />,
      'ar',
    );
    expect(screen.getByText('محدّث')).toBeInTheDocument();
  });
});
