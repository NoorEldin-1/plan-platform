// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import type { PlanPost, PlanPostPage } from '../../lib/api/content-plan';

const { router } = vi.hoisted(() => ({
  router: { replace: vi.fn(), refresh: vi.fn(), push: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/studio/plan',
}));
vi.mock('../../lib/session-context', () => ({
  useSession: () => ({ organization: { id: 'org1' }, permissions: [] }),
}));
vi.mock('../../app/(shell)/studio/plan/actions', () => ({
  getPostAction: vi.fn(),
  updatePostAction: vi.fn(),
  createPostAction: vi.fn(),
  archivePostAction: vi.fn(),
  restorePostAction: vi.fn(),
  listPostsAction: vi.fn(),
  sendToOneOsAction: vi.fn(),
  takeBackAction: vi.fn(),
}));

import * as actions from '../../app/(shell)/studio/plan/actions';
import { parsePlanView } from './plan-logic';
import { PlanView } from './plan-view';
import { samplePost } from './sample-post';

const TODAY = '2026-12-28';
const ID2 = '22222222-2222-4222-8222-222222222222';
const pageOf = (items: PlanPost[], canWrite = true): PlanPostPage =>
  ({
    items,
    total: items.length,
    page: 1,
    pageSize: 50,
    canWrite,
    summary: { posts: items.length, published: 0, views: 0, engagement: 0, late: 0 },
  }) as PlanPostPage;

function show(
  items: PlanPost[],
  {
    canWrite = true,
    locale = 'en' as 'en' | 'ar',
    query = {} as Record<string, string>,
    late = 0,
    linked = null as PlanPost | 'missing' | null,
    oneOs = null as { canSend: boolean } | null,
  } = {},
) {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : ar}>
      <ToastProvider>
        <ConfirmProvider>
          <PlanView
            view={parsePlanView(query, TODAY)}
            page={pageOf(items, canWrite)}
            lateCount={late}
            linked={linked}
            oneOs={oneOs}
            projects={[{ id: ID2, name: 'Atlas' }]}
            people={[]}
            today={TODAY}
          />
        </ConfirmProvider>
      </ToastProvider>
    </NextIntlClientProvider>,
  );
}
const saved = (post: PlanPost) => ({ ok: true as const, data: post });
const failed = (code: string, status: number) => ({
  ok: false as const,
  error: { code, status, message: code },
});
const table = () => within(screen.getByTestId('plan-table'));
const openPanel = async (user: ReturnType<typeof userEvent.setup>, heading = 'Winter offer') => {
  await user.click(
    table().getByRole('button', { name: (n) => n.endsWith(`Open the post: ${heading}`) }),
  );
  return within(await screen.findByRole('dialog'));
};

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
});

describe('the table', () => {
  it('says how many platforms are out when only some are', () => {
    show([
      samplePost({ channels: [{ channel: 'x', state: 'published' }, { channel: 'instagram' }] }),
    ]);
    expect(table().getByText('Out on 1 of 2')).toBeTruthy();
  });

  it('says so in Arabic too', () => {
    show(
      [samplePost({ channels: [{ channel: 'x', state: 'published' }, { channel: 'tiktok' }] })],
      {
        locale: 'ar',
      },
    );
    expect(table().getByText(/^نُشر على .+ من .+$/)).toBeTruthy();
  });

  it('hides a column, keeps the date, and remembers the choice', async () => {
    const user = userEvent.setup();
    const { unmount } = show([samplePost()]);
    expect(table().getByRole('columnheader', { name: 'Hashtags' })).toBeTruthy();
    await user.click(screen.getByTestId('plan-columns'));
    await user.click(await screen.findByRole('checkbox', { name: 'Hashtags' }));
    expect(table().queryByRole('columnheader', { name: 'Hashtags' })).toBeNull();
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Date' }).disabled).toBe(true);
    unmount();
    show([samplePost()]);
    expect(table().queryByRole('columnheader', { name: 'Hashtags' })).toBeNull();
  });

  it('is only read without the permission', () => {
    show([samplePost({ status: 'published', rating: 3 })], { canWrite: false });
    expect(screen.queryByTestId('plan-new')).toBeNull();
    expect(screen.queryByTestId('plan-import')).toBeNull();
    expect(screen.queryByTestId('plan-status')).toBeNull();
    expect(table().queryByRole('radio')).toBeNull();
    expect(screen.getByTestId('plan-export')).toBeTruthy();
  });

  it('tells an empty month from a filter without results', () => {
    const { unmount } = show([]);
    expect(screen.getByText('No posts this month')).toBeTruthy();
    unmount();
    show([], { query: { q: 'zzz' } });
    expect(screen.getByText('No post matches')).toBeTruthy();
  });
});

describe('changes in the table', () => {
  it('saves on Enter and cancels on Escape', async () => {
    const user = userEvent.setup();
    const post = samplePost();
    vi.mocked(actions.updatePostAction).mockResolvedValue(
      saved({ ...post, notes: 'Call them', version: 2 }),
    );
    show([post]);
    await user.click(table().getByRole('button', { name: 'Notes: Add a note' }));
    await user.type(table().getByRole('textbox', { name: 'Notes' }), 'nothing{Escape}');
    expect(actions.updatePostAction).not.toHaveBeenCalled();
    await user.click(table().getByRole('button', { name: 'Notes: Add a note' }));
    await user.type(table().getByRole('textbox', { name: 'Notes' }), 'Call them{Enter}');
    expect(await table().findByRole('button', { name: 'Notes: Call them' })).toBeTruthy();
    expect(actions.updatePostAction).toHaveBeenCalledTimes(1);
    expect(actions.updatePostAction).toHaveBeenCalledWith(post.id, 1, { notes: 'Call them' });
  });

  it('keeps the typed text when saving fails', async () => {
    const user = userEvent.setup();
    vi.mocked(actions.updatePostAction).mockRejectedValue(new TypeError('Failed to fetch'));
    show([samplePost()]);
    await user.click(table().getByRole('button', { name: 'Heading: Winter offer' }));
    const field = table().getByRole<HTMLTextAreaElement>('textbox', { name: 'Heading' });
    await user.clear(field);
    await user.type(field, 'New words{Enter}');
    expect(await screen.findByText(/^No connection/)).toBeTruthy();
    expect(table().getByRole<HTMLTextAreaElement>('textbox', { name: 'Heading' }).value).toBe(
      'New words',
    );
  });

  it('sends the second of two quick changes with the version of the first', async () => {
    const user = userEvent.setup();
    const post = samplePost({ status: 'published', channels: [{ channel: 'x' }] });
    const answers: ((v: Awaited<ReturnType<typeof actions.updatePostAction>>) => void)[] = [];
    vi.mocked(actions.updatePostAction).mockImplementation(
      () => new Promise((resolve) => answers.push(resolve)),
    );
    show([post]);
    await user.click(table().getByRole('radio', { name: '2 of 5' }));
    await user.click(table().getByRole('radio', { name: '4 of 5' }));
    expect(actions.updatePostAction).toHaveBeenCalledTimes(1);
    await act(async () => answers[0]!(saved({ ...post, rating: 2, version: 2 })));
    await waitFor(() => expect(actions.updatePostAction).toHaveBeenCalledTimes(2));
    expect(actions.updatePostAction).toHaveBeenLastCalledWith(post.id, 2, { rating: 4 });
    await act(async () => answers[1]!(saved({ ...post, rating: 4, version: 3 })));
  });

  it('takes the newest version when someone else was faster', async () => {
    const user = userEvent.setup();
    const post = samplePost();
    vi.mocked(actions.updatePostAction).mockResolvedValue(failed('STALE_VERSION', 409));
    vi.mocked(actions.getPostAction).mockResolvedValue(
      saved({ ...post, heading: 'Theirs', version: 5 }),
    );
    show([post]);
    await user.click(table().getByTestId('plan-status'));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Ready' }));
    expect(await table().findByRole('button', { name: 'Heading: Theirs' })).toBeTruthy();
    expect(await screen.findByText(/Changed by someone else/)).toBeTruthy();
  });
});

describe('the panel', () => {
  it('gives one platform its own text and takes it back', async () => {
    const user = userEvent.setup();
    const post = samplePost({ channels: [{ channel: 'instagram' }, { channel: 'x' }] });
    vi.mocked(actions.updatePostAction).mockResolvedValue(saved({ ...post, version: 2 }));
    show([post]);
    const panel = await openPanel(user);
    const forX = within(panel.getByRole('group', { name: 'Caption for' })).getByRole('button', {
      name: /^X/,
    });
    await user.click(forX);
    await user.click(panel.getByRole('button', { name: 'Own text for X' }));
    const caption = panel.getByRole('textbox', { name: /^Caption/ });
    await user.type(caption, ' on X');
    expect((caption as HTMLTextAreaElement).value).toBe('Hello on X');
    await user.click(panel.getByTestId('plan-save'));
    await waitFor(() => expect(actions.updatePostAction).toHaveBeenCalledTimes(1));
    const patch = vi.mocked(actions.updatePostAction).mock.calls[0]![2];
    expect(patch.caption).toBeUndefined();
    expect(patch.channels).toEqual([
      expect.objectContaining({ channel: 'instagram', caption: null }),
      expect.objectContaining({ channel: 'x', caption: 'Hello on X' }),
    ]);
  });

  it('creates one post on a double click', async () => {
    const user = userEvent.setup();
    vi.mocked(actions.createPostAction).mockResolvedValue(saved(samplePost()));
    show([]);
    await user.click(screen.getByTestId('plan-new'));
    const panel = within(await screen.findByRole('dialog'));
    await user.type(panel.getByRole('textbox', { name: /^Heading/ }), 'Twice');
    const save = panel.getByTestId('plan-save');
    act(() => {
      fireEvent.click(save);
      fireEvent.click(save);
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(actions.createPostAction).toHaveBeenCalledTimes(1);
  });

  it('asks before unsaved words are lost', async () => {
    const user = userEvent.setup();
    show([samplePost()]);
    const panel = await openPanel(user);
    await user.type(panel.getByRole('textbox', { name: /^Heading/ }), '!');
    await user.click(panel.getAllByRole('button', { name: 'Close' })[0]!);
    await user.click(await screen.findByRole('button', { name: 'Stay' }));
    expect(panel.getByRole<HTMLInputElement>('textbox', { name: /^Heading/ }).value).toBe(
      'Winter offer!',
    );
    await user.click(panel.getAllByRole('button', { name: 'Close' })[0]!);
    await user.click(await screen.findByRole('button', { name: 'Leave' }));
    await waitFor(() => expect(screen.queryByTestId('plan-panel')).toBeNull());
    expect(actions.updatePostAction).not.toHaveBeenCalled();
  });

  it('offers the newest version instead of overwriting it', async () => {
    const user = userEvent.setup();
    const post = samplePost();
    vi.mocked(actions.updatePostAction).mockResolvedValue(failed('STALE_VERSION', 409));
    vi.mocked(actions.getPostAction).mockResolvedValue(
      saved({ ...post, heading: 'Theirs', version: 5 }),
    );
    show([post]);
    const panel = await openPanel(user);
    await user.type(panel.getByRole('textbox', { name: /^Heading/ }), ' mine');
    await user.click(panel.getByTestId('plan-save'));
    await user.click(await panel.findByRole('button', { name: 'Open the newest version' }));
    await waitFor(() =>
      expect(screen.getByTestId('plan-panel').querySelector<HTMLInputElement>('input')!.value).toBe(
        'Theirs',
      ),
    );
  });

  it('deletes after a question and brings the post back', async () => {
    const user = userEvent.setup();
    const post = samplePost();
    vi.mocked(actions.archivePostAction).mockResolvedValue({
      ok: true,
      data: { ...post, version: 2 },
    } as never);
    vi.mocked(actions.restorePostAction).mockResolvedValue(saved({ ...post, version: 3 }));
    show([post]);
    const panel = await openPanel(user);
    await user.click(panel.getByRole('button', { name: 'Delete post' }));
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByTestId('plan-row')).toBeNull());
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(actions.restorePostAction).toHaveBeenCalledWith(post.id, 2));
  });

  it('refuses a published post without a platform, in words', async () => {
    const user = userEvent.setup();
    show([samplePost()]);
    const panel = await openPanel(user);
    await user.click(panel.getByTestId('plan-status'));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Published' }));
    await user.click(panel.getByTestId('plan-save'));
    expect(
      await panel.findByText('Choose a platform before marking the post published.'),
    ).toBeTruthy();
    expect(actions.updatePostAction).not.toHaveBeenCalled();
  });

  it('shows everything and changes nothing for a reader', async () => {
    const user = userEvent.setup();
    show([samplePost({ channels: [{ channel: 'x' }] })], { canWrite: false });
    const panel = await openPanel(user);
    expect(panel.queryByTestId('plan-save')).toBeNull();
    expect(panel.queryByRole('button', { name: 'Delete post' })).toBeNull();
    expect(panel.getByRole<HTMLInputElement>('textbox', { name: /^Heading/ }).readOnly).toBe(true);
  });
});

describe('links and late posts', () => {
  it('opens the post of a link, and says when it is not there', () => {
    const { unmount } = show([], { linked: samplePost() });
    expect(screen.getByTestId('plan-panel')).toBeTruthy();
    unmount();
    show([], { linked: 'missing' });
    expect(screen.getByText(/This post is not available/)).toBeTruthy();
  });

  it('leads from the notice to the late posts of every month', async () => {
    const user = userEvent.setup();
    show([samplePost()], { late: 2 });
    expect(screen.getByText('2 posts are past their time and not out yet')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Show them' }));
    expect(router.replace.mock.calls[0]![0]).toContain('late=true');
  });
});

describe('One OS', () => {
  const ready = samplePost({ status: 'ready', channels: [{ channel: 'x' }] });
  const bare = samplePost({ id: ID2, status: 'ready', heading: 'No platform' });
  const there = { ...ready, status: 'scheduled' as const, externalRef: 'os1' };
  const answer = (results: object[]) =>
    // The answer takes a moment, as a real one does: a double click falls into it.
    vi.mocked(actions.sendToOneOsAction).mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { ok: true, data: { results: results as never } };
    });

  it('is nowhere while it is not connected, and a reader cannot send', () => {
    const first = show([ready], { linked: ready });
    expect(screen.queryByTestId('plan-send')).toBeNull();
    expect(screen.queryByTestId('one-os-note')).toBeNull();
    first.unmount();
    show([there], { linked: there, oneOs: { canSend: false }, canWrite: false });
    expect(screen.queryByTestId('plan-send')).toBeNull();
    expect(screen.getByTestId('one-os-note')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Take back' })).toBeNull();
  });

  it('sends the chosen posts once and keeps the ones that did not arrive, with the reason', async () => {
    const user = userEvent.setup();
    const second = samplePost({ ...ready, id: ID2.replace('2', '3'), heading: 'Too long' });
    vi.mocked(actions.listPostsAction).mockResolvedValue(
      saved(
        pageOf([
          ready,
          bare,
          second,
          samplePost({ id: ID2.replace('2', '4'), heading: 'An idea' }),
        ]) as never,
      ) as never,
    );
    show([ready], { oneOs: { canSend: true } });
    await user.click(screen.getByTestId('plan-send'));
    const dialog = within(await screen.findByRole('dialog'));
    await waitFor(() => expect(dialog.getAllByTestId('one-os-row')).toHaveLength(3));
    // without a platform it cannot go, and says so
    expect(dialog.getByText('Choose a platform for this post first.')).toBeTruthy();
    answer([
      { postId: ready.id, ok: true, code: null, message: null, post: there },
      { postId: second.id, ok: false, code: 'ONE_OS_REJECTED', message: 'Too long for X' },
    ]);
    await user.dblClick(dialog.getByTestId('one-os-go'));
    expect(await dialog.findByText('Too long for X')).toBeTruthy();
    expect(actions.sendToOneOsAction).toHaveBeenCalledTimes(1);
    expect(dialog.queryByText('Winter offer')).toBeNull();
  });

  it('asks to save first, and takes a post back after a question', async () => {
    const user = userEvent.setup();
    show([there], { linked: there, oneOs: { canSend: true } });
    const back = screen.getByRole<HTMLButtonElement>('button', { name: 'Take back' });
    await user.type(screen.getByRole('textbox', { name: /^Heading/ }), '!');
    expect(back.disabled).toBe(true);
    await user.type(screen.getByRole('textbox', { name: /^Heading/ }), '{Backspace}');
    vi.mocked(actions.takeBackAction).mockResolvedValue(saved({ ...ready, version: 2 }));
    await user.click(back);
    expect(actions.takeBackAction).not.toHaveBeenCalled();
    await user.click((await screen.findAllByRole('button', { name: 'Take back' })).at(-1)!);
    await waitFor(() => expect(screen.getByTestId('one-os-send-one')).toBeTruthy());
  });
});

describe('the calendar', () => {
  const cells = () => [
    ...screen.getByTestId('plan-calendar').querySelectorAll<HTMLElement>('[data-date]'),
  ];

  it('lays December 2026 out from Sunday in English and Saturday in Arabic', () => {
    const query = { view: 'calendar', month: '2026-12' };
    const { unmount } = show([], { query });
    expect(cells()[0]!.dataset.date).toBe('2026-11-29');
    expect(cells().filter((c) => !c.classList.contains('out'))).toHaveLength(31);
    unmount();
    show([], { query, locale: 'ar' });
    expect(cells()[0]!.dataset.date).toBe('2026-11-28');
  });

  it('shows three posts of a day and the rest on request', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 5 }, (_, i) =>
      samplePost({ id: `11111111-1111-4111-8111-11111111111${i}`, heading: `Post ${i}` }),
    );
    show(many, { query: { view: 'calendar', month: '2026-12' } });
    const day = cells().find((c) => c.dataset.date === '2026-12-10')!;
    expect(within(day).getAllByTestId('plan-event')).toHaveLength(3);
    await user.click(within(day).getByRole('button', { name: '2 more' }));
    const all = within(await screen.findByRole('dialog'));
    expect(all.getAllByTestId('plan-event')).toHaveLength(5);
  });
});
