// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@plan/ui';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import type { DeliveryItem, NotificationItem, PreferenceItem } from '../../lib/notifications/model';

const push = vi.fn();
const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh }) }));
vi.mock('../../app/(shell)/notifications/actions', () => ({
  markReadAction: vi.fn(),
  markUnreadAction: vi.fn(),
  markAllReadAction: vi.fn(),
  listNotificationsAction: vi.fn(),
  setPreferenceAction: vi.fn(),
}));

const bell = {
  setUnread: vi.fn(),
  created: new Set<(n: NotificationItem) => void>(),
  read: new Set<(c: object) => void>(),
  live: true,
};
vi.mock('./notifications-provider', () => ({
  useNotifications: () => ({
    unread: 0,
    live: bell.live,
    setUnread: bell.setUnread,
    onCreated: (l: (n: NotificationItem) => void) => (
      bell.created.add(l),
      () => bell.created.delete(l)
    ),
    onRead: (l: (c: object) => void) => (bell.read.add(l), () => bell.read.delete(l)),
  }),
}));

import {
  listNotificationsAction,
  markAllReadAction,
  markReadAction,
  markUnreadAction,
  setPreferenceAction,
} from '../../app/(shell)/notifications/actions';
import { NotificationsView } from './notifications-view';

const now = Date.now();
const note = (id: string, over: Partial<NotificationItem> = {}): NotificationItem => ({
  id,
  eventType: 'approval.requested',
  category: 'approval',
  title: { en: `English ${id}`, ar: `عربي ${id}` },
  body: null,
  link: `/approvals/${id}`,
  resourceType: null,
  resourceId: null,
  data: {},
  createdAt: new Date(now - Number(id) * 60_000).toISOString(),
  readAt: null,
  ...over,
});
const prefs: PreferenceItem[] = [
  {
    category: 'approval',
    required: false,
    channels: { in_app: { enabled: true, default: true }, email: { enabled: true, default: true } },
  },
  {
    category: 'security',
    required: true,
    channels: { in_app: { enabled: true, default: true }, email: { enabled: true, default: true } },
  },
];

function renderView(
  props: Partial<Parameters<typeof NotificationsView>[0]> = {},
  locale: 'en' | 'ar' = 'en',
) {
  const wrap = ({ children }: { children: ReactNode }) => (
    <NextIntlClientProvider locale={locale} messages={locale === 'ar' ? ar : en}>
      <ToastProvider>{children}</ToastProvider>
    </NextIntlClientProvider>
  );
  return render(
    <NotificationsView
      initialItems={[note('1'), note('2', { readAt: new Date(now).toISOString() })]}
      initialCursor={null}
      initialPreferences={prefs}
      deliveries={null}
      {...props}
    />,
    { wrapper: wrap },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listNotificationsAction).mockResolvedValue({
    ok: true,
    data: { items: [], nextCursor: null, unreadCount: 0 },
  });
  bell.created.clear();
  bell.read.clear();
});

describe('NotificationsView', () => {
  it('lists notifications, counts the tabs and filters by read state', async () => {
    const user = userEvent.setup();
    renderView();
    expect(screen.getAllByTestId('notification-item')).toHaveLength(2);
    expect(screen.getByRole('tab', { name: /All/ })).toHaveTextContent('2');
    await user.click(screen.getByRole('tab', { name: /Unread/ }));
    expect(screen.getAllByTestId('notification-item')).toHaveLength(1);
    expect(screen.getByText('English 1')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /^Read/ }));
    expect(screen.getByText('English 2')).toBeInTheDocument();
    expect(screen.queryByText('English 1')).not.toBeInTheDocument();
  });

  it('shows the empty states', async () => {
    const user = userEvent.setup();
    renderView({ initialItems: [note('2', { readAt: new Date(now).toISOString() })] });
    await user.click(screen.getByRole('tab', { name: /Unread/ }));
    expect(screen.getByText('You are all caught up')).toBeInTheDocument();
  });

  it('marks one notification read, syncs the bell, and can undo it', async () => {
    const user = userEvent.setup();
    vi.mocked(markReadAction).mockResolvedValue({
      ok: true,
      data: { ...note('1'), readAt: new Date().toISOString(), unreadCount: 0 },
    });
    vi.mocked(markUnreadAction).mockResolvedValue({
      ok: true,
      data: { ...note('1'), readAt: null, unreadCount: 1 },
    });
    renderView();
    const first = screen.getAllByTestId('notification-item')[0]!;
    await user.click(within(first).getByRole('button', { name: 'Mark read' }));
    await waitFor(() => expect(first).toHaveAttribute('data-read', 'true'));
    expect(markReadAction).toHaveBeenCalledWith(note('1').id);
    expect(bell.setUnread).toHaveBeenLastCalledWith(0);
    await user.click(within(first).getByRole('button', { name: 'Mark unread' }));
    await waitFor(() => expect(first).toHaveAttribute('data-read', 'false'));
    expect(bell.setUnread).toHaveBeenLastCalledWith(1);
  });

  it('opening a notification marks it read and navigates to its link', async () => {
    const user = userEvent.setup();
    vi.mocked(markReadAction).mockResolvedValue({
      ok: true,
      data: { ...note('1'), readAt: new Date().toISOString(), unreadCount: 0 },
    });
    renderView();
    await user.click(screen.getByText('English 1'));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/approvals/1'));
    expect(markReadAction).toHaveBeenCalled();
  });

  it('never follows an unsafe link', async () => {
    const user = userEvent.setup();
    vi.mocked(markReadAction).mockResolvedValue({
      ok: true,
      data: { ...note('1'), readAt: new Date().toISOString(), unreadCount: 0 },
    });
    renderView({ initialItems: [note('1', { link: 'https://evil.example/x' })] });
    await user.click(screen.getByText('English 1'));
    await waitFor(() => expect(markReadAction).toHaveBeenCalled());
    expect(push).not.toHaveBeenCalled();
  });

  it('marks everything read', async () => {
    const user = userEvent.setup();
    vi.mocked(markAllReadAction).mockResolvedValue({
      ok: true,
      data: { updated: 1, unreadCount: 0 },
    });
    renderView();
    await user.click(screen.getByTestId('mark-all-read'));
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId('notification-item')
          .every((i) => i.getAttribute('data-read') === 'true'),
      ).toBe(true),
    );
    expect(bell.setUnread).toHaveBeenLastCalledWith(0);
    expect(screen.getByTestId('mark-all-read')).toBeDisabled();
  });

  it('shows an error toast and keeps the state when the action fails', async () => {
    const user = userEvent.setup();
    vi.mocked(markAllReadAction).mockResolvedValue({
      ok: false,
      error: { status: 503, code: 'UNAVAILABLE', message: 'x' },
    });
    renderView();
    await user.click(screen.getByTestId('mark-all-read'));
    expect(await screen.findByText('Something went wrong. Please try again.')).toBeInTheDocument();
    expect(screen.getAllByTestId('notification-item')[0]).toHaveAttribute('data-read', 'false');
  });

  it('adds a live notification on top and applies a read from another tab', async () => {
    renderView();
    act(() => bell.created.forEach((l) => l(note('0', { title: { en: 'Brand new' } }))));
    expect(screen.getAllByTestId('notification-item')[0]).toHaveTextContent('Brand new');
    act(() => bell.read.forEach((l) => l({ id: note('1').id, readAt: new Date().toISOString() })));
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId('notification-item')
          .find((i) => i.textContent?.includes('English 1')),
      ).toHaveAttribute('data-read', 'true'),
    );
  });

  it('catches up when the socket goes live with one small request, never a page refresh', async () => {
    vi.mocked(listNotificationsAction).mockResolvedValue({
      ok: true,
      data: {
        items: [note('0', { title: { en: 'Missed while connecting' } })],
        nextCursor: null,
        unreadCount: 5,
      },
    });
    renderView();
    await waitFor(() =>
      expect(screen.getAllByTestId('notification-item')[0]).toHaveTextContent(
        'Missed while connecting',
      ),
    );
    expect(listNotificationsAction).toHaveBeenCalledWith({});
    expect(bell.setUnread).toHaveBeenCalledWith(5);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('does not catch up while the channel is not live', async () => {
    bell.live = false;
    try {
      renderView();
      await Promise.resolve();
      expect(listNotificationsAction).not.toHaveBeenCalled();
    } finally {
      bell.live = true;
    }
  });

  it('loads more with the cursor and de-duplicates', async () => {
    const user = userEvent.setup();
    vi.mocked(listNotificationsAction).mockResolvedValue({
      ok: true,
      data: { items: [note('1'), note('3')], nextCursor: null, unreadCount: 2 },
    });
    renderView({ initialCursor: 'cur' });
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(screen.getAllByTestId('notification-item')).toHaveLength(3));
    expect(listNotificationsAction).toHaveBeenCalledWith({ cursor: 'cur' });
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('preferences: toggles save through the API, required categories are locked', async () => {
    const user = userEvent.setup();
    const updated = [
      {
        ...prefs[0]!,
        channels: { ...prefs[0]!.channels, email: { enabled: false, default: true } },
      },
      prefs[1]!,
    ];
    vi.mocked(setPreferenceAction).mockResolvedValue({ ok: true, data: updated });
    renderView();
    expect(screen.getByTestId('pref-security-email')).toBeDisabled();
    expect(screen.getByTestId('pref-security-in_app')).toBeDisabled();
    await user.click(screen.getByTestId('pref-approval-email'));
    expect(setPreferenceAction).toHaveBeenCalledWith({
      category: 'approval',
      channel: 'email',
      enabled: false,
    });
    await waitFor(() => expect(screen.getByTestId('pref-approval-email')).not.toBeChecked());
  });

  it('delivery failures are only rendered when provided (administrators)', () => {
    const d: DeliveryItem = {
      id: 'd1',
      recipientUserId: 'u',
      recipientEmail: 'omar@example.com',
      notificationId: null,
      eventType: 'approval.requested',
      channel: 'email',
      status: 'failed',
      attempts: 3,
      lastError: 'Connection timeout',
      lastAttemptAt: new Date(now).toISOString(),
      sentAt: null,
      createdAt: new Date(now).toISOString(),
    };
    const { unmount } = renderView();
    expect(screen.queryByTestId('delivery-failures')).not.toBeInTheDocument();
    unmount();
    renderView({ deliveries: [d] });
    expect(screen.getByTestId('delivery-failures')).toHaveTextContent('Connection timeout');
    expect(screen.getByTestId('delivery-failures')).toHaveTextContent('omar@example.com');
  });

  it('renders in Arabic with Arabic titles and labels', () => {
    renderView({}, 'ar');
    expect(screen.getByRole('heading', { level: 1, name: 'الإشعارات' })).toBeInTheDocument();
    expect(screen.getByText('عربي 1')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /غير المقروءة/ })).toBeInTheDocument();
  });
});
