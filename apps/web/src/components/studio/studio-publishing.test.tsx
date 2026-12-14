// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import en from '../../../messages/en.json';
import ar from '../../../messages/ar.json';
import type { PublishingJob, PublishingSchedule, StudioAccount } from '../../lib/api/publishing';
import { SessionProvider } from '../../lib/session-context';
import type { Session } from '../../lib/session-model';

const refresh = vi.fn();
const replace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, replace, push: vi.fn() }),
  usePathname: () => '/studio/queue',
}));
vi.mock('../../app/(shell)/studio/publishing-actions', () => ({
  createScheduleAction: vi.fn(),
  publishedAccountsAction: vi.fn(async () => ({ ok: true, data: [] })),
  rescheduleAction: vi.fn(),
  cancelScheduleAction: vi.fn(),
  retryJobAction: vi.fn(),
  lookupJobAction: vi.fn(),
  cancelJobAction: vi.fn(),
  resolveJobAction: vi.fn(),
  getJobAction: vi.fn(async () => ({ ok: true, data: { events: [] } })),
}));

vi.mock('../../app/(shell)/studio/inbox/actions', () => ({ updateInboxItemAction: vi.fn() }));

import {
  cancelJobAction,
  createScheduleAction,
  getJobAction,
  publishedAccountsAction,
  rescheduleAction,
  resolveJobAction,
  retryJobAction,
} from '../../app/(shell)/studio/publishing-actions';
import { fakeInstances } from '../../test/echarts-fake';
import { StudioAnalyticsView } from './studio-analytics-view';
import { StudioCalendarView } from './studio-calendar-view';
import { StudioInboxView } from './studio-inbox-view';
import { StudioQueueView } from './studio-queue-view';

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

const job = (over: Partial<PublishingJob>): PublishingJob => ({
  id: 'j1',
  scheduleId: 's1',
  postId: 'p1',
  brandId: 'b1',
  revision: 1,
  versionId: 'v1',
  socialAccountId: 'a1',
  provider: 'test',
  status: 'failed',
  runAt: null,
  attemptCount: 2,
  reconcileCount: 0,
  providerPostId: null,
  providerUrl: null,
  lastErrorCode: 'PROVIDER_REJECTED',
  lastErrorMessage: 'The caption was refused',
  publishedAt: null,
  finishedAt: null,
  testMode: true,
  actions: { canCancel: false, canRetry: true, canResolve: false, canLookup: false },
  version: 3,
  createdAt: '',
  updatedAt: '',
  ...over,
});

const queue = (
  jobs: PublishingJob[],
  over: Partial<Parameters<typeof StudioQueueView>[0]> = {},
) => (
  <StudioQueueView
    jobs={jobs}
    total={jobs.length}
    offset={0}
    limit={25}
    filter="all"
    posts={{ p1: 'Launch post' }}
    accounts={{ a1: 'Acme Test' }}
    {...over}
  />
);

beforeEach(() => vi.clearAllMocks());

describe('queue', () => {
  it('shows state, failure reason and the test mode label', () => {
    wrap(['social.read'], queue([job({})]));
    expect(screen.getByTestId('test-mode-banner')).toHaveTextContent('TEST MODE');
    expect(screen.getByText('Launch post')).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(screen.getByText(/The caption was refused/)).toBeInTheDocument();
  });

  it('shows the job an alert links to first and highlighted, even when it is not on this page', () => {
    const linked = job({ id: 'j9', postId: 'p1', status: 'reconciliation_required' });
    wrap(['social.read'], queue([job({ id: 'j1', status: 'published' })], { focus: linked }));
    const rows = screen.getAllByTestId('queue-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute('data-focused', 'true');
    expect(rows[0]).toHaveAttribute('id', 'job-j9');
    expect(rows[1]).not.toHaveAttribute('data-focused');
  });

  it('does not list the linked job twice when it is on this page', () => {
    const linked = job({ id: 'j1' });
    wrap(['social.read'], queue([job({ id: 'j2' }), linked], { focus: linked }));
    const rows = screen.getAllByTestId('queue-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute('id', 'job-j1');
  });

  it('offers only the actions the API allows', () => {
    wrap(
      [],
      queue([
        job({
          actions: { canCancel: false, canRetry: false, canResolve: false, canLookup: false },
        }),
      ]),
    );
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resolve' })).toBeNull();
  });

  it('keeps the reconcile-first answer on the page instead of retrying', async () => {
    vi.mocked(retryJobAction).mockResolvedValue({
      ok: false,
      error: { status: 409, code: 'PUBLISHING_RECONCILE_FIRST', message: 'x' },
    });
    wrap(['social.publish'], queue([job({})]));
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retryJobAction).toHaveBeenCalledWith('j1', 3);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Look it up or resolve it by hand/);
  });

  it('resolves an uncertain send as published only with a provider id', async () => {
    vi.mocked(resolveJobAction).mockResolvedValue({ ok: true, data: job({ status: 'published' }) });
    const uncertain = job({
      status: 'reconciliation_required',
      actions: { canCancel: false, canRetry: false, canResolve: true, canLookup: true },
    });
    wrap(['social.publish'], queue([uncertain]));
    expect(screen.getByText(/1 job needs reconciliation/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Resolve' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(screen.getByLabelText('It was published'));
    const save = screen.getByRole('button', { name: 'Save resolution' });
    expect(save).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/Provider post id/), 'ig_123');
    expect(save).toBeEnabled();
    await userEvent.click(save);
    await waitFor(() =>
      expect(resolveJobAction).toHaveBeenCalledWith('j1', 3, {
        outcome: 'published',
        providerPostId: 'ig_123',
      }),
    );
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  });

  it('shows the stale 409 of a resolution inside the dialog', async () => {
    vi.mocked(resolveJobAction).mockResolvedValue({
      ok: false,
      error: { status: 409, code: 'PUBLISHING_JOB_STATE', message: 'x' },
    });
    const uncertain = job({
      status: 'reconciliation_required',
      actions: { canCancel: false, canRetry: false, canResolve: true, canLookup: false },
    });
    wrap(['social.publish'], queue([uncertain]));
    await userEvent.click(screen.getByRole('button', { name: 'Resolve' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save resolution' }));
    expect((await screen.findAllByText(/changed state in the meantime/)).length).toBeGreaterThan(0);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(refresh).toHaveBeenCalled();
  });

  it('asks before cancelling a job and does nothing when the person declines', async () => {
    vi.mocked(cancelJobAction).mockResolvedValue({ ok: true, data: job({ status: 'cancelled' }) });
    const cancellable = job({
      status: 'scheduled',
      actions: { canCancel: true, canRetry: false, canResolve: false, canLookup: false },
    });
    wrap(['social.schedule'], queue([cancellable]));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Cancel the job for "Launch post"?');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep it' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(cancelJobAction).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel job' }),
    );
    await waitFor(() => expect(cancelJobAction).toHaveBeenCalledWith('j1', 3));
  });

  it('disables the other buttons while one action runs', async () => {
    let finish: (v: unknown) => void = () => undefined;
    vi.mocked(retryJobAction).mockReturnValue(
      new Promise((r) => {
        finish = r;
      }) as never,
    );
    const both = job({
      status: 'failed',
      actions: { canCancel: true, canRetry: true, canResolve: true, canLookup: false },
    });
    wrap(['social.publish'], queue([both]));
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Resolve' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    finish({ ok: true, data: job({}) });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Resolve' })).toBeEnabled());
  });

  it('says what is wrong with the link of a manual resolution', async () => {
    const uncertain = job({
      status: 'reconciliation_required',
      actions: { canCancel: false, canRetry: false, canResolve: true, canLookup: false },
    });
    wrap(['social.publish'], queue([uncertain]));
    await userEvent.click(screen.getByRole('button', { name: 'Resolve' }));
    await userEvent.click(screen.getByLabelText('It was published'));
    await userEvent.type(screen.getByLabelText(/Link to the post/), 'not a link');
    expect(await screen.findByText(/starts with http/)).toBeInTheDocument();
  });

  it('names the history events in the page language', async () => {
    vi.mocked(getJobAction).mockResolvedValue({
      ok: true,
      data: {
        events: [
          {
            id: 'e1',
            attemptNo: 1,
            actorMembershipId: null,
            kind: 'stuck_recovered',
            fromStatus: 'running',
            toStatus: 'retry_wait',
            at: '2026-12-10T10:00:00.000Z',
            code: null,
            message: null,
          },
        ],
      },
    } as never);
    wrap(['social.read'], queue([job({})]), 'ar');
    await userEvent.click(screen.getByRole('button', { name: ar.studioPublishing.queue.history }));
    const list = await screen.findByTestId('job-events');
    expect(list).toHaveTextContent(ar.studioPublishing.events.stuck_recovered);
    expect(list).toHaveTextContent(ar.studioPublishing.status.retry_wait);
    expect(list).not.toHaveTextContent('stuck_recovered');
  });

  it('renders in Arabic', () => {
    wrap(['social.read'], queue([job({})]), 'ar');
    expect(screen.getByText('فشل')).toBeInTheDocument();
  });
});

const schedule = (over: Partial<PublishingSchedule> = {}): PublishingSchedule => ({
  id: 's1',
  postId: 'p1',
  brandId: 'b1',
  revision: 1,
  versionId: 'v1',
  scheduledAt: '2026-12-14T07:30:00.000Z',
  timeZone: 'Africa/Cairo',
  localTime: '2026-12-14T09:30',
  utcOffset: '+02:00',
  status: 'active',
  testMode: true,
  createdByMembershipId: 'm',
  cancelledAt: null,
  cancelReason: null,
  version: 5,
  actions: { canReschedule: true, canCancel: true },
  jobs: [
    job({
      status: 'scheduled',
      actions: { canCancel: true, canRetry: false, canResolve: false, canLookup: false },
    }),
  ],
  ...over,
});

const calendar = (schedules: PublishingSchedule[]) => (
  <StudioCalendarView
    view="week"
    anchor="2026-12-14"
    today="2026-12-13"
    days={[
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
      '2026-12-19',
      '2026-12-20',
    ]}
    schedules={schedules}
    posts={{ p1: 'Launch post' }}
    approvedPosts={[]}
    accounts={{ a1: 'Acme Test' }}
    brands={[{ id: 'b1', name: 'Acme', timezone: 'Africa/Cairo' }]}
    brandId=""
    status="active"
  />
);

describe('calendar', () => {
  it('filters by schedule status (kept in the URL next to the brand filter)', async () => {
    replace.mockClear();
    wrap(['social.read'], calendar([schedule()]));
    await userEvent.click(screen.getByRole('combobox', { name: 'Filter by status' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Cancelled' }));
    expect(replace).toHaveBeenCalledWith(expect.stringContaining('status=cancelled'));
    await userEvent.click(screen.getByRole('combobox', { name: 'Filter by status' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Scheduled' }));
    expect(replace).toHaveBeenLastCalledWith(expect.not.stringContaining('status='));
  });

  it('places a post on its account-local day with the time zone shown', () => {
    wrap(['social.read'], calendar([schedule()]));
    const chip = screen.getByTestId('calendar-chip');
    expect(chip).toHaveTextContent('09:30');
    expect(chip).toHaveTextContent('Africa/Cairo (UTC+02:00)');
  });

  it('offers the suggested next valid time when the clock skips the chosen one', async () => {
    vi.mocked(rescheduleAction).mockResolvedValue({
      ok: false,
      error: {
        status: 422,
        code: 'SCHEDULE_TIME_NONEXISTENT',
        message: 'x',
        details: { nextValidLocalTime: '2026-03-29T03:00' },
      },
    });
    wrap(['social.read', 'social.schedule'], calendar([schedule()]));
    await userEvent.click(screen.getByTestId('calendar-chip'));
    await userEvent.click(await screen.findByRole('button', { name: 'Reschedule' }));
    const use = await screen.findByRole('button', { name: 'Use 2026-03-29 03:00' });
    await userEvent.click(use);
    vi.mocked(rescheduleAction).mockResolvedValue({ ok: true, data: schedule() });
    await userEvent.click(screen.getByRole('button', { name: 'Reschedule' }));
    await waitFor(() =>
      expect(rescheduleAction).toHaveBeenLastCalledWith('s1', 5, {
        localTime: '2026-03-29T03:00',
        timeZone: 'Africa/Cairo',
      }),
    );
  });

  it('asks which occurrence of an ambiguous time and sends the choice', async () => {
    vi.mocked(rescheduleAction).mockResolvedValueOnce({
      ok: false,
      error: {
        status: 422,
        code: 'SCHEDULE_TIME_AMBIGUOUS',
        message: 'x',
        details: {
          options: [
            { disambiguation: 'earlier', utc: '2026-10-25T22:30:00.000Z', utcOffset: '+03:00' },
            { disambiguation: 'later', utc: '2026-10-25T23:30:00.000Z', utcOffset: '+02:00' },
          ],
        },
      },
    });
    wrap(['social.read', 'social.schedule'], calendar([schedule()]));
    await userEvent.click(screen.getByTestId('calendar-chip'));
    await userEvent.click(await screen.findByRole('button', { name: 'Reschedule' }));
    const later = await screen.findByLabelText('The later one (UTC+02:00)');
    expect(screen.getByRole('button', { name: 'Reschedule' })).toBeDisabled();
    await userEvent.click(later);
    vi.mocked(rescheduleAction).mockResolvedValue({ ok: true, data: schedule() });
    await userEvent.click(screen.getByRole('button', { name: 'Reschedule' }));
    await waitFor(() =>
      expect(rescheduleAction).toHaveBeenLastCalledWith(
        's1',
        5,
        expect.objectContaining({ disambiguation: 'later' }),
      ),
    );
  });

  it('is read-only without the schedule permission', async () => {
    wrap(['social.read'], calendar([schedule()]));
    expect(screen.queryByRole('button', { name: 'Schedule a post' })).toBeNull();
    await userEvent.click(screen.getByTestId('calendar-chip'));
    expect(await screen.findByText(/view this schedule but not change it/)).toBeInTheDocument();
  });

  it('schedules an approved post with its approved version and revision', async () => {
    vi.mocked(createScheduleAction).mockResolvedValue({ ok: true, data: {} });
    wrap(
      ['social.read', 'social.schedule'],
      <StudioCalendarView
        view="week"
        anchor="2026-12-14"
        today="2026-12-13"
        days={['2026-12-14']}
        schedules={[]}
        posts={{}}
        approvedPosts={[
          {
            id: 'p9',
            title: 'Approved one',
            brandId: 'b1',
            status: 'approved',
            revision: 4,
            approvedVersionId: 'v9',
            targets: [{ socialAccountId: 'a1', provider: 'test' }],
          },
        ]}
        accounts={{ a1: 'Acme Test' }}
        brands={[{ id: 'b1', name: 'Acme', timezone: 'Africa/Cairo' }]}
        brandId=""
        status="active"
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Schedule a post' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Schedule' }));
    await waitFor(() =>
      expect(createScheduleAction).toHaveBeenCalledWith('p9', {
        versionId: 'v9',
        expectedRevision: 4,
        localTime: '2026-12-14T09:00',
      }),
    );
  });
});

describe('scheduling after a partial publish', () => {
  const calendar = () => (
    <StudioCalendarView
      view="week"
      anchor="2026-12-14"
      today="2026-12-13"
      days={['2026-12-14']}
      schedules={[]}
      posts={{}}
      approvedPosts={[
        {
          id: 'p9',
          title: 'Fixed caption',
          brandId: 'b1',
          status: 'approved',
          revision: 5,
          approvedVersionId: 'v9',
          targets: [
            { socialAccountId: 'a1', provider: 'test' },
            { socialAccountId: 'a2', provider: 'test' },
          ],
        },
      ]}
      accounts={{ a1: 'Live account', a2: 'Failed account' }}
      brands={[{ id: 'b1', name: 'Acme', timezone: 'Africa/Cairo' }]}
      brandId=""
      status="active"
    />
  );

  it('leaves out an account that already published the post and marks it', async () => {
    vi.mocked(publishedAccountsAction).mockResolvedValue({ ok: true, data: ['a1'] });
    vi.mocked(createScheduleAction).mockResolvedValue({ ok: true, data: {} });
    wrap(['social.read', 'social.schedule'], calendar());
    await userEvent.click(screen.getByRole('button', { name: 'Schedule a post' }));
    const live = await screen.findByRole('checkbox', { name: 'Live account (already published)' });
    expect(live).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Failed account' })).toBeChecked();
    expect(screen.queryByTestId('republish-confirm')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    await waitFor(() =>
      expect(createScheduleAction).toHaveBeenLastCalledWith('p9', {
        versionId: 'v9',
        expectedRevision: 5,
        localTime: '2026-12-14T09:00',
        accountIds: ['a2'],
      }),
    );
  });

  it('publishes to it again only after an explicit confirmation', async () => {
    vi.mocked(publishedAccountsAction).mockResolvedValue({ ok: true, data: ['a1'] });
    vi.mocked(createScheduleAction).mockResolvedValue({ ok: true, data: {} });
    wrap(['social.read', 'social.schedule'], calendar());
    await userEvent.click(screen.getByRole('button', { name: 'Schedule a post' }));
    await userEvent.click(
      await screen.findByRole('checkbox', { name: 'Live account (already published)' }),
    );
    expect(screen.getByTestId('republish-confirm')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Schedule' })).toBeDisabled();
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: 'Publish again to accounts that already have this post',
      }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    await waitFor(() =>
      expect(createScheduleAction).toHaveBeenLastCalledWith('p9', {
        versionId: 'v9',
        expectedRevision: 5,
        localTime: '2026-12-14T09:00',
        accountIds: ['a2', 'a1'],
        republish: true,
      }),
    );
  });
});

const account = (over: Partial<StudioAccount>): StudioAccount => ({
  id: 'a1',
  provider: 'instagram',
  accountType: 'business',
  displayName: 'Acme IG',
  handle: null,
  status: 'connected',
  testMode: false,
  brandId: null,
  capabilities: {
    capabilities: {
      connect: 'verified',
      publish: 'verified',
      media: 'verified',
      analytics: 'not_verified',
      messages: 'unsupported',
      comments: 'not_verified',
    },
  },
  ...over,
});

describe('inbox', () => {
  it('shows each capability state per account', () => {
    wrap(['social.read'], <StudioInboxView accounts={[account({})]} />);
    expect(screen.getByTestId('inbox-messages')).toHaveAttribute('data-state', 'unsupported');
    expect(screen.getByTestId('inbox-messages')).toHaveTextContent('Not supported by this account');
    expect(screen.getByTestId('inbox-comments')).toHaveTextContent('Not verified yet');
  });
});

const analyticsOptions = { brands: [{ id: 'b1', name: 'Brand One' }], providers: ['instagram'] };
const analyticsProps = {
  accounts: [account({})],
  options: analyticsOptions,
  brandId: '',
  provider: '',
  offset: 0,
  limit: 25,
};

describe('analytics', () => {
  it('draws published and failed per group with ECharts, with a donut for the share', async () => {
    const row = (key: string, label: string, published: number, failed: number) => ({
      key,
      label,
      published,
      failed,
      metricsLinkPending: 0,
      lastPublishedAt: null,
      metrics: {},
    });
    wrap(
      ['social.read'],
      <StudioAnalyticsView
        {...analyticsProps}
        result={{
          groupBy: 'platform',
          total: 7,
          items: [
            row('x', 'x', 5, 1),
            row('instagram', 'instagram', 4, 0),
            row('tiktok', 'tiktok', 3, 0),
            row('youtube', 'youtube', 2, 0),
            row('linkedin', 'linkedin', 1, 0),
            row('pinterest', 'pinterest', 1, 0),
            row('threads', 'threads', 0, 2),
          ],
        }}
      />,
    );
    await waitFor(() => expect(fakeInstances).toHaveLength(2));
    const bar = fakeInstances[0]!.options[0] as { series: { name: string; data: number[] }[] };
    expect(bar.series.map((s) => s.name)).toEqual(['Published', 'Failed']);
    expect(bar.series[0]!.data).toEqual([5, 4, 3, 2, 1, 1, 0]);
    // six groups with posts: the largest four and the rest together, at most five parts
    const donut = fakeInstances[1]!.options[0] as { series: { data: { name: string }[] }[] };
    expect(donut.series[0]!.data.map((d) => d.name)).toEqual([
      'x',
      'instagram',
      'tiktok',
      'youtube',
      'Other',
    ]);
  });

  it('draws no chart when nothing was published or failed', () => {
    wrap(
      ['social.read'],
      <StudioAnalyticsView
        {...analyticsProps}
        result={{ groupBy: 'platform', total: 0, items: [] }}
      />,
    );
    expect(screen.queryByTestId('analytics-chart')).toBeNull();
  });

  it('shows the capability state of an account row and flags a pending metrics link', () => {
    wrap(
      ['social.read'],
      <StudioAnalyticsView
        {...analyticsProps}
        result={{
          groupBy: 'account',
          total: 1,
          items: [
            {
              key: 'a1',
              label: 'Acme IG',
              published: 2,
              failed: 1,
              metricsLinkPending: 1,
              lastPublishedAt: '2026-12-10T10:00:00.000Z',
              metrics: {},
            },
          ],
        }}
      />,
    );
    expect(screen.getByText(/Metrics link pending/)).toBeInTheDocument();
    expect(screen.getByTestId('analytics-row')).toHaveTextContent('Not verified yet');
    expect(screen.getByTestId('analytics-row')).toHaveTextContent('No readings yet');
  });

  it('shows the grouped values, names an empty campaign key and pages by group', () => {
    wrap(
      ['social.read'],
      <StudioAnalyticsView
        {...analyticsProps}
        offset={25}
        result={{
          groupBy: 'campaign',
          total: 60,
          items: [
            {
              key: 'c1',
              label: 'Winter',
              published: 3,
              failed: 0,
              metricsLinkPending: 0,
              lastPublishedAt: null,
              metrics: { likes: 7 },
            },
            {
              key: '',
              label: null,
              published: 1,
              failed: 0,
              metricsLinkPending: 0,
              lastPublishedAt: null,
              metrics: {},
            },
          ],
        }}
      />,
    );
    const rows = screen.getAllByTestId('analytics-row');
    expect(rows[0]).toHaveTextContent('Winter');
    expect(rows[0]).toHaveTextContent('likes: 7');
    expect(rows[1]).toHaveTextContent('No campaign');
    expect(screen.getByText('Showing 26-50 of 60')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Platform' })).toBeInTheDocument();
  });
});
