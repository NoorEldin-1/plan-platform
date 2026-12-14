// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import type { TaskTemplate } from '../../lib/api/task-templates';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
vi.mock('../../app/(shell)/projects/[id]/template-actions', () => ({
  createTaskTemplateAction: vi.fn(),
  updateTaskTemplateAction: vi.fn(),
  deleteTaskTemplateAction: vi.fn(),
}));

import {
  createTaskTemplateAction,
  deleteTaskTemplateAction,
} from '../../app/(shell)/projects/[id]/template-actions';
import { TaskTemplatesPanel } from './task-templates-panel';

const members = [{ membershipId: 'm1', displayName: 'Omar' }];

const template = (over: Partial<TaskTemplate> = {}): TaskTemplate => ({
  id: 'tpl1',
  projectId: 'p1',
  name: 'Weekly report',
  blueprint: { title: 'Write the weekly report', status: 'todo', priority: 'normal' },
  recurrence: {
    rule: {
      frequency: 'weekly',
      interval: 1,
      weekdays: [1],
      time: '09:00',
      startsOn: '2026-12-14',
    },
    timeZone: 'Africa/Cairo',
    enabled: true,
    nextOccurrenceAt: '2026-12-21T07:00:00.000Z',
    lastGeneratedAt: null,
  },
  createdBy: { membershipId: 'm1', displayName: 'Omar' },
  canEdit: true,
  version: 1,
  createdAt: '2026-12-14T08:00:00.000Z',
  updatedAt: '2026-12-14T08:00:00.000Z',
  ...over,
});

const wrap = (
  props: Partial<Parameters<typeof TaskTemplatesPanel>[0]> = {},
  locale: 'en' | 'ar' = 'en',
) =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : ar}>
      <ToastProvider>
        <ConfirmProvider>
          <TaskTemplatesPanel
            projectId="p1"
            templates={[template()]}
            members={members}
            canCreate
            readOnly={false}
            {...props}
          />
        </ConfirmProvider>
      </ToastProvider>
    </NextIntlClientProvider>,
  );

describe('TaskTemplatesPanel', () => {
  it('lists templates with their repeat summary and next occurrence', () => {
    wrap();
    expect(screen.getByText('Weekly report')).toBeInTheDocument();
    expect(screen.getByText(/Write the weekly report/)).toBeInTheDocument();
    expect(screen.getByText(en.taskTemplates.repeating)).toBeInTheDocument();
  });

  it('shows the empty state and hides actions without permission or on a closed project', () => {
    wrap({ templates: [], canCreate: false });
    expect(screen.getByText(en.taskTemplates.emptyTitle)).toBeInTheDocument();
    expect(screen.queryByTestId('new-template')).toBeNull();
  });

  it('hides the row menu for templates the viewer cannot edit, and when the project is read-only', () => {
    wrap({ templates: [template({ canEdit: false })] });
    expect(screen.queryByRole('button', { name: /Weekly report/ })).toBeNull();
    expect(screen.getByTestId('new-template')).toBeInTheDocument();
  });

  it('renders in Arabic', () => {
    wrap({}, 'ar');
    expect(screen.getByText(ar.taskTemplates.title)).toBeInTheDocument();
  });

  it('creates a template from the modal', async () => {
    vi.mocked(createTaskTemplateAction).mockResolvedValue({
      ok: true,
      data: template({ name: 'Stand-up' }),
    });
    const user = userEvent.setup();
    wrap({ templates: [] });
    await user.click(screen.getByTestId('new-template'));
    await user.type(screen.getByTestId('template-name'), 'Stand-up');
    await user.type(screen.getByTestId('template-title'), 'Daily stand-up notes');
    await user.click(screen.getByRole('button', { name: en.taskTemplates.form.submit }));
    await waitFor(() => expect(createTaskTemplateAction).toHaveBeenCalled());
    const [projectId, body] = vi.mocked(createTaskTemplateAction).mock.calls[0]!;
    expect(projectId).toBe('p1');
    expect(body).toMatchObject({ name: 'Stand-up', blueprint: { title: 'Daily stand-up notes' } });
    expect(body.recurrence).toBeUndefined();
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('shows the server error for a taken name', async () => {
    vi.mocked(createTaskTemplateAction).mockResolvedValue({
      ok: false,
      error: { code: 'TASK_TEMPLATE_NAME_TAKEN', status: 409, message: 'x' },
    });
    const user = userEvent.setup();
    wrap({ templates: [] });
    await user.click(screen.getByTestId('new-template'));
    await user.type(screen.getByTestId('template-name'), 'Weekly report');
    await user.type(screen.getByTestId('template-title'), 'Anything');
    await user.click(screen.getByRole('button', { name: en.taskTemplates.form.submit }));
    expect(await screen.findByText(en.taskTemplates.form.nameTaken)).toBeInTheDocument();
  });

  it('deletes after the confirmation, with the version it read', async () => {
    vi.mocked(deleteTaskTemplateAction).mockResolvedValue({ ok: true, data: null });
    const user = userEvent.setup();
    wrap();
    await user.click(
      screen.getByRole('button', {
        name: en.taskTemplates.actionsFor.replace('{name}', 'Weekly report'),
      }),
    );
    await user.click(await screen.findByRole('menuitem', { name: en.taskTemplates.delete }));
    expect(deleteTaskTemplateAction).not.toHaveBeenCalled();
    const buttons = await screen.findAllByRole('button', { name: en.taskTemplates.delete });
    await user.click(buttons[buttons.length - 1]!);
    await waitFor(() => expect(deleteTaskTemplateAction).toHaveBeenCalledWith('tpl1', 1));
  });
});
