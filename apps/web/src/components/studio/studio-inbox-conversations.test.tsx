// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import en from '../../../messages/en.json';
import ar from '../../../messages/ar.json';
import type { StudioAccount } from '../../lib/api/publishing';
import type { InboxItem } from '../../lib/api/studio-inbox';
import { SessionProvider } from '../../lib/session-context';
import type { Session } from '../../lib/session-model';

const refresh = vi.fn();
const replace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, replace, push: vi.fn() }),
  usePathname: () => '/studio/inbox',
}));
vi.mock('../../app/(shell)/studio/inbox/actions', () => ({ updateInboxItemAction: vi.fn() }));

import { updateInboxItemAction } from '../../app/(shell)/studio/inbox/actions';
import { StudioInboxView } from './studio-inbox-view';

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
  featureFlags: ['studio.inbox'],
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

const account = (over: Partial<StudioAccount> = {}): StudioAccount =>
  ({
    id: 'a1',
    provider: 'x',
    accountType: 'profile',
    displayName: 'Acme on X',
    handle: '@acme',
    status: 'connected',
    needsReauthorization: false,
    scopes: [],
    testMode: false,
    brandId: 'b1',
    capabilities: {
      accountType: 'profile',
      allowedMedia: ['text'],
      limits: { maxTextLength: 280, maxMedia: 4, verified: false },
      capabilities: {
        connect: 'not_verified',
        publish: 'not_verified',
        media: 'not_verified',
        analytics: 'not_verified',
        messages: 'unsupported',
        comments: 'not_verified',
      },
    },
    connectedAt: '',
    disconnectedAt: null,
    lastErrorCode: null,
    version: 1,
    ...over,
  }) as StudioAccount;

const item = (over: Partial<InboxItem> = {}): InboxItem => ({
  id: 'i1',
  socialAccountId: 'a1',
  provider: 'x',
  kind: 'mention',
  author: '@fan',
  body: 'Loved the launch',
  occurredAt: '2026-01-02T10:00:00.000Z',
  status: 'open',
  assigneeMembershipId: null,
  handledAt: null,
  version: 4,
  ...over,
});

const view = (items: InboxItem[], sync: object[] = []) => (
  <StudioInboxView
    accounts={[account()]}
    conversations={{
      list: { items, total: items.length, hasMore: false },
      sync: sync as never,
      members: [{ membershipId: 'm1', displayName: 'Dana' }],
      status: 'open',
      accountId: '',
    }}
  />
);

beforeEach(() => vi.clearAllMocks());

describe('inbox conversations', () => {
  it('lists conversations, shows the selected one and says replies happen in the provider app', () => {
    wrap(['social.read'], view([item(), item({ id: 'i2', author: '@other', body: 'Second' })]));
    expect(screen.getAllByTestId('inbox-item')).toHaveLength(2);
    expect(screen.getByTestId('inbox-detail')).toHaveTextContent('Loved the launch');
    expect(screen.getByText(/Replies are written in the provider's own app/)).toBeInTheDocument();
    // no handling controls without social.publish
    expect(screen.queryByRole('button', { name: 'Mark done' })).not.toBeInTheDocument();
  });

  it('says why an account has nothing to show instead of an empty list alone', () => {
    wrap(
      ['social.read'],
      view(
        [],
        [
          {
            socialAccountId: 'a1',
            lastStatus: 'skipped_capability',
            lastErrorCode: 'inbox_not_verified',
          },
        ],
      ),
    );
    expect(screen.getByText('No conversations')).toBeInTheDocument();
    expect(screen.getByTestId('inbox-sync')).toHaveAttribute('data-reason', 'notVerified');
    expect(screen.getByTestId('inbox-sync')).toHaveTextContent(
      'Not verified with this provider yet',
    );
  });

  it('marks an item done with its version and refreshes', async () => {
    vi.mocked(updateInboxItemAction).mockResolvedValue({
      ok: true,
      data: item({ status: 'done' }),
    });
    wrap(['social.read', 'social.publish'], view([item()]));
    await userEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    await waitFor(() =>
      expect(updateInboxItemAction).toHaveBeenCalledWith('i1', 4, { status: 'done' }),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('reports a stale item and reloads the list', async () => {
    vi.mocked(updateInboxItemAction).mockResolvedValue({
      ok: false,
      error: { status: 409, code: 'STALE_VERSION', message: 'stale' },
    });
    wrap(['social.read', 'social.publish'], view([item()]));
    await userEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    expect(await screen.findByText(/changed by someone else/)).toBeInTheDocument();
    expect(refresh).toHaveBeenCalled();
  });

  it('shows the feature-off notice and keeps the readiness cards when the feature is off', () => {
    wrap(['social.read'], <StudioInboxView accounts={[account()]} />);
    expect(screen.getByTestId('inbox-feature-off')).toBeInTheDocument();
    expect(screen.getByTestId('inbox-comments')).toHaveAttribute('data-state', 'not_verified');
  });

  it('renders in Arabic', () => {
    wrap(['social.read'], view([item()]), 'ar');
    expect(screen.getByTestId('inbox-conversations')).toHaveTextContent('المحادثات');
  });
});
