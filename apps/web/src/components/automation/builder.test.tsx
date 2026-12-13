// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import type { ActionInfo, Run, WorkflowDetail } from '../../lib/api/automation';

const push = vi.fn();
const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, refresh, replace: vi.fn() }),
  usePathname: () => '/automation/w1',
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('../../app/(shell)/automation/actions', () => ({
  saveWorkflowAction: vi.fn(),
  validateWorkflowAction: vi.fn(),
  publishWorkflowAction: vi.fn(),
  setWorkflowEnabledAction: vi.fn(),
  replayRunAction: vi.fn(),
}));
// React Flow needs a real layout engine; the canvas has its own mapping tests (definition.test.ts).
vi.mock('./canvas', () => ({ WorkflowCanvas: () => <div data-testid="workflow-canvas" /> }));

import { WorkflowBuilder } from './builder';
import { ReplayGate } from './replay-gate';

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

const catalogue: ActionInfo[] = [
  {
    key: 'notification.send',
    requiredPermission: 'automation.manage',
    inputSchema: {
      type: 'object',
      properties: { title: { type: 'string' } },
      required: ['title'],
    },
  },
];

const workflow = (definition: unknown): WorkflowDetail => ({
  id: 'w1',
  name: 'Notify',
  description: null,
  definition,
  enabled: true,
  latestVersion: 1,
  currentVersionId: 'v1',
  triggerType: 'event',
  nextFireAt: null,
  runAsMembershipId: 'm1',
  archived: false,
  version: 3,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  versions: [],
});

const definition = {
  trigger: { type: 'event', event: 'task.created' },
  conditions: [{ path: 'payload.to', op: 'eq', value: 'submitted' }],
  actions: [{ key: 'notification.send', input: { title: 'Hi' } }],
};

beforeEach(() => {
  push.mockReset();
  refresh.mockReset();
});

describe('WorkflowBuilder', () => {
  it('is read-only without automation.manage: no edit, add, move, remove or publish controls', () => {
    wrap(
      <WorkflowBuilder
        workflow={workflow(definition)}
        catalogue={catalogue}
        hooks={[]}
        canManage={false}
      />,
    );
    for (const id of [
      'save',
      'validate',
      'publish',
      'toggle-enabled',
      'add-condition',
      'add-action',
      'builder-name',
      'new-action-key',
    ])
      expect(screen.queryByTestId(id)).toBeNull();
    expect(screen.queryByRole('button', { name: /Move .* up|Move .* down|Remove / })).toBeNull();
    // The step editor shows the values but every control is disabled.
    expect(screen.getByTestId('trigger-type')).toBeDisabled();
    expect(screen.getByTestId('trigger-event')).toBeDisabled();
    // Reading the runs is still possible.
    expect(screen.getByTestId('runs-link')).toHaveAttribute('href', '/automation/w1/runs');
  });

  it('offers every edit control with automation.manage', () => {
    wrap(
      <WorkflowBuilder
        workflow={workflow(definition)}
        catalogue={catalogue}
        hooks={[]}
        canManage
      />,
    );
    for (const id of ['save', 'validate', 'publish', 'toggle-enabled', 'add-condition'])
      expect(screen.getByTestId(id)).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Remove Action 1' })).toBeInTheDocument();
    expect(screen.getByTestId('trigger-event')).toBeEnabled();
  });

  it('Arabic step list shows translated events and formatted dates, never raw keys or ISO strings', () => {
    const { unmount } = wrap(
      <WorkflowBuilder
        workflow={workflow(definition)}
        catalogue={catalogue}
        hooks={[]}
        canManage={false}
      />,
      'ar',
    );
    const list = screen.getByTestId('step-list');
    expect(list).toHaveTextContent('تم إنشاء مهمة');
    expect(list.textContent).not.toContain('task.created');
    unmount();

    wrap(
      <WorkflowBuilder
        workflow={workflow({
          ...definition,
          trigger: { type: 'at', at: '2027-03-04T09:30:00.000Z' },
        })}
        catalogue={catalogue}
        hooks={[]}
        canManage={false}
      />,
      'ar',
    );
    const steps = screen.getByTestId('step-list');
    expect(steps.textContent).not.toContain('2027-03-04T09:30');
    expect(steps).toHaveTextContent('UTC');
  });

  it('asks before an in-app link drops unsaved changes, and only navigates when confirmed', async () => {
    const user = userEvent.setup();
    wrap(
      <WorkflowBuilder
        workflow={workflow(definition)}
        catalogue={catalogue}
        hooks={[]}
        canManage
      />,
    );
    // Without unsaved changes the link is not intercepted.
    const runs = screen.getByTestId('runs-link');
    const clean = fireEvent.click(runs);
    expect(clean).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();

    await user.click(screen.getByTestId('add-condition'));
    await user.click(screen.getByTestId('runs-link'));
    let dialog = await screen.findByRole('dialog', { name: 'Leave without saving?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(push).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('runs-link'));
    dialog = await screen.findByRole('dialog', { name: 'Leave without saving?' });
    await user.click(within(dialog).getByRole('button', { name: 'Leave' }));
    expect(push).toHaveBeenCalledWith('/automation/w1/runs');
  });
});

describe('ReplayGate', () => {
  const run = (status: string, type = 'event') =>
    ({ id: 'r1', workflowId: 'w1', status, trigger: { type } }) as unknown as Run;

  it('is hidden without automation.replay, even for a failed run', () => {
    wrap(<ReplayGate permissions={['automation.read', 'automation.manage']} run={run('failed')} />);
    expect(screen.queryByTestId('replay')).toBeNull();
  });

  it('is shown with automation.replay for failed, blocked or cancelled runs only', () => {
    const { unmount } = wrap(
      <ReplayGate permissions={['automation.replay']} run={run('blocked')} />,
    );
    expect(screen.getByTestId('replay')).toBeInTheDocument();
    unmount();
    const second = wrap(<ReplayGate permissions={['automation.replay']} run={run('succeeded')} />);
    expect(screen.queryByTestId('replay')).toBeNull();
    second.unmount();
    wrap(<ReplayGate permissions={['*']} run={run('blocked', 'intake_capped')} />);
    expect(screen.queryByTestId('replay')).toBeNull();
  });
});
