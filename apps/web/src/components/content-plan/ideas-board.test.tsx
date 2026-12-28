// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import en from '../../../messages/en.json';
import type { PlanIdea, PlanIdeaPage } from '../../lib/api/content-plan';

const { router } = vi.hoisted(() => ({
  router: { replace: vi.fn(), refresh: vi.fn(), push: vi.fn() },
}));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('../../app/(shell)/studio/plan/actions', () => ({
  createIdeaAction: vi.fn(),
  updateIdeaAction: vi.fn(),
  archiveIdeaAction: vi.fn(),
  convertIdeaAction: vi.fn(),
}));

import * as actions from '../../app/(shell)/studio/plan/actions';
import { IdeasBoard } from './ideas-board';
import { samplePost } from './sample-post';

const idea = {
  id: '11111111-1111-4111-8111-111111111111',
  projectId: null,
  projectName: null,
  projectNameAr: null,
  product: null,
  title: 'Behind the scenes',
  details: '',
  channels: [],
  version: 1,
} as unknown as PlanIdea;
const show = (items: PlanIdea[], canWrite = true) =>
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ToastProvider>
        <ConfirmProvider>
          <IdeasBoard
            page={{ items, total: items.length, page: 1, pageSize: 50, canWrite } as PlanIdeaPage}
            projects={[]}
            today="2026-12-28"
          />
        </ConfirmProvider>
      </ToastProvider>
    </NextIntlClientProvider>,
  );
beforeEach(() => vi.resetAllMocks());

describe('the idea bank', () => {
  it('adds one idea however often Enter is pressed, and ignores blanks', async () => {
    const user = userEvent.setup();
    vi.mocked(actions.createIdeaAction).mockResolvedValue({ ok: true, data: idea });
    show([]);
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'New idea' });
    await user.type(field, '   {Enter}');
    expect(actions.createIdeaAction).not.toHaveBeenCalled();
    await user.type(field, 'A thought');
    fireEvent.submit(field.form!);
    fireEvent.submit(field.form!);
    await waitFor(() => expect(field.value).toBe(''));
    expect(actions.createIdeaAction).toHaveBeenCalledTimes(1);
    expect(actions.createIdeaAction).toHaveBeenCalledWith({ title: 'A thought' });
  });

  it('turns an idea into a post and opens it', async () => {
    const user = userEvent.setup();
    const post = samplePost({ plannedDate: '2026-12-28' });
    vi.mocked(actions.convertIdeaAction).mockResolvedValue({ ok: true, data: post });
    show([idea]);
    await user.click(screen.getByRole('button', { name: 'Turn into a post' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: 'Turn into a post' }));
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(`/studio/plan?month=2026-12&post=${post.id}`),
    );
    expect(actions.convertIdeaAction).toHaveBeenCalledWith(idea.id, {
      expectedVersion: 1,
      plannedDate: '2026-12-28',
      plannedTime: null,
    });
  });

  it('says when a colleague already used the idea', async () => {
    const user = userEvent.setup();
    vi.mocked(actions.convertIdeaAction).mockResolvedValue({
      ok: false,
      error: { code: 'IDEA_NOT_OPEN', status: 409, message: '' },
    });
    show([idea]);
    await user.click(screen.getByRole('button', { name: 'Turn into a post' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: 'Turn into a post' }));
    expect(await screen.findByText('This idea was already used or archived.')).toBeTruthy();
    expect(router.refresh).toHaveBeenCalled();
  });

  it('is only read without the permission', () => {
    show([idea], false);
    expect(screen.getByText('Behind the scenes')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});
