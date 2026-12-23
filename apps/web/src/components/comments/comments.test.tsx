// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import type { RichDoc } from '@plan/validation';
import en from '../../../messages/en.json';
import ar from '../../../messages/ar.json';
import { cleanPastedHtml } from './rich-editor';
import type { ActivityPage, Comment, CommentPage } from '../../lib/api/comments';

vi.mock('./actions', () => ({
  listCommentsAction: vi.fn(),
  createCommentAction: vi.fn(),
  updateCommentAction: vi.fn(),
  deleteCommentAction: vi.fn(),
  commentHistoryAction: vi.fn(),
  mentionCandidatesAction: vi.fn(async () => ({ ok: true, data: [] })),
  projectActivityAction: vi.fn(),
}));
vi.mock('./use-resource-live', () => ({ useResourceLive: vi.fn() }));
// The real Tiptap editor is covered by the browser E2E; here a textarea stands in for it.
vi.mock('./rich-editor', () => ({
  RichEditor: ({
    label,
    onChange,
    onSubmit,
  }: {
    label: string;
    onChange(s: { doc: RichDoc; empty: boolean }): void;
    onSubmit(): void;
  }) => (
    <textarea
      aria-label={label}
      onChange={(e) =>
        onChange({
          doc: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: e.target.value }] }],
          },
          empty: e.target.value.trim() === '',
        })
      }
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.ctrlKey) onSubmit();
      }}
    />
  ),
}));

import {
  commentHistoryAction,
  createCommentAction,
  deleteCommentAction,
  listCommentsAction,
  projectActivityAction,
  updateCommentAction,
} from './actions';
import { ActivityFeed } from './activity-feed';
import { CommentThread } from './comment-thread';
import { RichView } from './rich-view';

const wrap = (ui: ReactNode, locale: 'en' | 'ar' = 'en') =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : ar}>
      <ToastProvider>
        <ConfirmProvider>{ui}</ConfirmProvider>
      </ToastProvider>
    </NextIntlClientProvider>,
  );

const text = (t: string): RichDoc => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }],
});
const comment = (over: Partial<Comment> = {}): Comment => ({
  id: 'c1',
  resourceType: 'project',
  resourceId: 'p1',
  parentId: null,
  author: { userId: 'u2', displayName: 'Layla Hassan' },
  body: text('Hello team'),
  text: 'Hello team',
  mentions: [],
  createdAt: '2026-12-10T10:00:00.000Z',
  editedAt: null,
  deletedAt: null,
  version: 1,
  capabilities: { edit: false, delete: false },
  ...over,
});
const page = (items: Comment[], nextCursor: string | null = null): CommentPage => ({
  items: items.map((c) => ({ ...c, replies: [] })),
  nextCursor,
});
const thread = (initial: CommentPage | null, props: { readOnly?: boolean } = {}) => (
  <CommentThread
    resourceType="project"
    resourceId="p1"
    initial={initial}
    currentUserId="u1"
    live={false}
    {...props}
  />
);

describe('RichView', () => {
  it('renders text as text and never as markup', () => {
    const { container } = render(
      <RichView
        doc={{
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: '<img src=x onerror=alert(1)>' },
                {
                  type: 'text',
                  text: 'bad',
                  marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
                },
                {
                  type: 'text',
                  text: 'good',
                  marks: [{ type: 'link', attrs: { href: 'https://ok.example/' } }],
                },
                { type: 'mention', attrs: { id: 'u1', label: 'Omar' } },
              ],
            },
          ],
        }}
      />,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
    const links = [...container.querySelectorAll('a')];
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', 'https://ok.example/');
    expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer nofollow');
    expect(container.querySelector('.x-mention')).toHaveTextContent('@Omar');
  });

  it('renders lists, quotes, code and unknown nodes safely', () => {
    const { container } = render(
      <RichView
        doc={{
          type: 'doc',
          content: [
            {
              type: 'bulletList',
              content: [
                {
                  type: 'listItem',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }],
                },
              ],
            },
            {
              type: 'blockquote',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'q' }] }],
            },
            { type: 'codeBlock', content: [{ type: 'text', text: '<b>' }] },
            { type: 'script', content: [{ type: 'text', text: 'alert(1)' }] },
          ],
        }}
      />,
    );
    expect(container.querySelector('ul li p')).toHaveTextContent('a');
    expect(container.querySelector('blockquote')).toBeInTheDocument();
    expect(container.querySelector('pre code')?.textContent).toBe('<b>');
    expect(container.querySelector('script')).toBeNull();
  });
});

describe('CommentThread', () => {
  it('lists comments with author, relative time and only the actions the API allows', () => {
    wrap(
      thread(
        page([
          comment({
            id: 'a',
            capabilities: { edit: true, delete: true },
            version: 2,
            editedAt: '2026-12-10T11:00:00.000Z',
          }),
          comment({ id: 'b', body: text('Second') }),
        ]),
      ),
    );
    const items = screen.getAllByTestId('comment');
    expect(items).toHaveLength(2);
    const first = within(items[0]!);
    expect(first.getByText('Hello team')).toBeInTheDocument();
    expect(first.getByText(/edited/)).toBeInTheDocument();
    expect(first.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(first.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    const second = within(items[1]!);
    expect(second.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(second.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(second.getByRole('button', { name: 'Reply' })).toBeInTheDocument();
  });

  it('shows the empty state and the read-only note without a composer', () => {
    wrap(thread(page([]), { readOnly: true }));
    expect(screen.getByText('No comments yet. Start the discussion.')).toBeInTheDocument();
    expect(screen.getByText(/archived/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Post comment' })).toBeNull();
  });

  it('posts a comment, clears the composer and reloads', async () => {
    vi.mocked(createCommentAction).mockResolvedValue({ ok: true, data: comment({ id: 'n' }) });
    vi.mocked(listCommentsAction).mockResolvedValue({
      ok: true,
      data: page([comment({ id: 'n', body: text('Fresh') })]),
    });
    const user = userEvent.setup();
    wrap(thread(page([])));
    const post = screen.getByRole('button', { name: 'Post comment' });
    expect(post).toBeDisabled();
    await user.type(screen.getByLabelText('Write a comment'), 'Fresh');
    expect(post).toBeEnabled();
    await user.click(post);
    await waitFor(() => expect(screen.getByText('Fresh')).toBeInTheDocument());
    expect(createCommentAction).toHaveBeenCalledWith(
      { resourceType: 'project', resourceId: 'p1' },
      text('Fresh'),
    );
  });

  it('shows the translated API error and keeps the text when posting fails', async () => {
    vi.mocked(createCommentAction).mockResolvedValue({
      ok: false,
      error: { status: 409, code: 'PROJECT_ARCHIVED', message: 'x' },
    });
    const user = userEvent.setup();
    wrap(thread(page([])));
    await user.type(screen.getByLabelText('Write a comment'), 'Hi');
    await user.click(screen.getByRole('button', { name: 'Post comment' }));
    expect(await screen.findByTestId('comment-error')).toHaveTextContent(
      'The project is archived and read-only.',
    );
    expect(screen.getByRole('button', { name: 'Post comment' })).toBeEnabled();
  });

  it('Ctrl+Enter posts from the keyboard', async () => {
    vi.mocked(createCommentAction).mockResolvedValue({ ok: true, data: comment() });
    vi.mocked(listCommentsAction).mockResolvedValue({ ok: true, data: page([]) });
    const user = userEvent.setup();
    wrap(thread(page([])));
    await user.type(screen.getByLabelText('Write a comment'), 'Hi');
    await user.keyboard('{Control>}{Enter}{/Control}');
    await waitFor(() => expect(createCommentAction).toHaveBeenCalled());
  });

  it('replies to a comment', async () => {
    vi.mocked(createCommentAction).mockResolvedValue({ ok: true, data: comment({ id: 'r' }) });
    vi.mocked(listCommentsAction).mockResolvedValue({ ok: true, data: page([comment()]) });
    const user = userEvent.setup();
    wrap(thread(page([comment()])));
    const reply = screen.getByRole('button', { name: 'Reply' });
    await user.click(reply);
    expect(reply).toHaveAttribute('aria-expanded', 'true');
    await user.type(screen.getByLabelText('Write a reply'), 'Thanks');
    await user.click(screen.getByRole('button', { name: 'Post reply' }));
    await waitFor(() =>
      expect(createCommentAction).toHaveBeenCalledWith(
        { resourceType: 'project', resourceId: 'p1' },
        text('Thanks'),
        'c1',
      ),
    );
  });

  it('edits with the version the editor started from', async () => {
    vi.mocked(updateCommentAction).mockResolvedValue({ ok: true, data: comment() });
    vi.mocked(listCommentsAction).mockResolvedValue({ ok: true, data: page([comment()]) });
    const user = userEvent.setup();
    wrap(thread(page([comment({ version: 3, capabilities: { edit: true, delete: false } })])));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.type(screen.getByLabelText('Edit comment'), 'x');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateCommentAction).toHaveBeenCalledWith('c1', text('x'), 3));
  });

  it('asks for confirmation before deleting, and does nothing when cancelled', async () => {
    vi.mocked(deleteCommentAction).mockResolvedValue({ ok: true, data: null });
    vi.mocked(listCommentsAction).mockResolvedValue({ ok: true, data: page([]) });
    const user = userEvent.setup();
    wrap(thread(page([comment({ capabilities: { edit: false, delete: true } })])));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(deleteCommentAction).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete comment' }),
    );
    await waitFor(() => expect(deleteCommentAction).toHaveBeenCalledWith('c1'));
  });

  it('renders a deleted comment as a tombstone with no actions', () => {
    wrap(
      thread(page([comment({ body: null, text: null, deletedAt: '2026-12-10T12:00:00.000Z' })])),
    );
    expect(screen.getByText('This comment was deleted.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reply' })).toBeNull();
  });

  it('shows earlier versions on demand', async () => {
    vi.mocked(commentHistoryAction).mockResolvedValue({
      ok: true,
      data: [{ revision: 1, body: text('Original wording'), editedAt: '2026-12-10T11:00:00.000Z' }],
    });
    const user = userEvent.setup();
    wrap(thread(page([comment({ version: 2, capabilities: { edit: true, delete: true } })])));
    const toggle = screen.getByRole('button', { name: /History/ });
    await user.click(toggle);
    expect(await screen.findByText('Original wording')).toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await user.click(toggle);
    expect(screen.queryByText('Original wording')).toBeNull();
  });

  it('loads the first page itself when the server could not, with a retry', async () => {
    vi.mocked(listCommentsAction).mockResolvedValueOnce({
      ok: false,
      error: { status: 503, code: 'UNAVAILABLE', message: 'x' },
    });
    const user = userEvent.setup();
    wrap(thread(null));
    expect(await screen.findByText('Comments could not be loaded.')).toBeInTheDocument();
    vi.mocked(listCommentsAction).mockResolvedValueOnce({ ok: true, data: page([comment()]) });
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Hello team')).toBeInTheDocument();
  });

  it('pages older comments', async () => {
    vi.mocked(listCommentsAction).mockResolvedValue({
      ok: true,
      data: page([comment({ id: 'old', body: text('Older one') })]),
    });
    const user = userEvent.setup();
    wrap(thread(page([comment()], 'cursor-1')));
    await user.click(screen.getByRole('button', { name: 'Load older comments' }));
    expect(await screen.findByText('Older one')).toBeInTheDocument();
    expect(listCommentsAction).toHaveBeenLastCalledWith(
      { resourceType: 'project', resourceId: 'p1' },
      'cursor-1',
    );
    expect(screen.queryByRole('button', { name: 'Load older comments' })).toBeNull();
  });

  it('renders in Arabic', () => {
    wrap(thread(page([])), 'ar');
    expect(screen.getByText('التعليقات')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'نشر التعليق' })).toBeInTheDocument();
  });
});

describe('ActivityFeed', () => {
  const feed: ActivityPage = {
    items: [
      {
        id: 'a1',
        operation: 'comment.create',
        resourceType: 'comment',
        resourceId: 'c',
        actor: { userId: 'u', displayName: 'Omar' },
        createdAt: '2026-12-10T10:00:00.000Z',
      },
      {
        id: 'a2',
        operation: 'something.new',
        resourceType: 'x',
        resourceId: null,
        actor: null,
        createdAt: '2026-12-09T10:00:00.000Z',
      },
    ],
    nextCursor: 'n',
  };

  it('phrases known and unknown operations and pages on demand', async () => {
    vi.mocked(projectActivityAction).mockResolvedValue({
      ok: true,
      data: {
        items: [{ ...feed.items[0]!, id: 'a3', operation: 'project.create' }],
        nextCursor: null,
      },
    });
    const user = userEvent.setup();
    wrap(<ActivityFeed projectId="p1" initial={feed} live={false} />);
    const items = screen.getAllByTestId('activity-item');
    expect(items[0]).toHaveTextContent('Omar posted a comment');
    expect(items[1]).toHaveTextContent('System made a change');
    await user.click(screen.getByRole('button', { name: /Show more/ }));
    await waitFor(() => expect(screen.getAllByTestId('activity-item')).toHaveLength(3));
    expect(screen.queryByRole('button', { name: /Show more/ })).toBeNull();
  });

  it('shows empty and error states', async () => {
    vi.mocked(projectActivityAction).mockResolvedValue({
      ok: false,
      error: { status: 500, code: 'X', message: 'x' },
    });
    const { unmount } = wrap(
      <ActivityFeed projectId="p1" initial={{ items: [], nextCursor: null }} live={false} />,
    );
    expect(screen.getByText('No activity yet.')).toBeInTheDocument();
    unmount();
    wrap(<ActivityFeed projectId="p1" initial={null} live={false} />);
    expect(await screen.findByText('Activity could not be loaded.')).toBeInTheDocument();
  });
});

describe('cleanPastedHtml', () => {
  it('keeps the cells of a table apart and ignores the wrapper of Google Docs', () => {
    expect(cleanPastedHtml('<tr><td>a</td><td>b</td>\n<td>c</td></tr>')).toBe(
      '<tr><td>a | </td><td>b | </td>\n<td>c</td></tr>',
    );
    expect(cleanPastedHtml('<b style="font-weight:normal;" id="x">a <b>b</b></b>')).toBe(
      '<span>a <b>b</b></b>',
    );
  });
});
