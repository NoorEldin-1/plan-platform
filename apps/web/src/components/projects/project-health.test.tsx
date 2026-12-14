// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import type { ProjectHealth } from '../../lib/api/project-health';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
vi.mock('../../app/(shell)/projects/[id]/health-actions', () => ({
  setProjectHealthOverrideAction: vi.fn(),
  resetProjectHealthOverrideAction: vi.fn(),
}));

import {
  resetProjectHealthOverrideAction,
  setProjectHealthOverrideAction,
} from '../../app/(shell)/projects/[id]/health-actions';
import { HealthOverrideNote, ProjectHealthFact } from './project-health';

const health = (over: Partial<ProjectHealth> = {}): ProjectHealth => ({
  projectId: 'p1',
  status: 'active',
  calculated: { value: 'at_risk', reasons: ['overdue_milestones'] },
  override: null,
  effective: 'at_risk',
  canOverride: true,
  version: 4,
  ...over,
});

const wrap = (h: ProjectHealth, locale: 'en' | 'ar' = 'en') =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : ar}>
      <ToastProvider>
        <ConfirmProvider>
          <dl>
            <div>
              <dt>Health</dt>
              <ProjectHealthFact health={h} projectId="p1" />
            </div>
          </dl>
          <HealthOverrideNote health={h} projectId="p1" />
        </ConfirmProvider>
      </ToastProvider>
    </NextIntlClientProvider>,
  );

const overridden = (): ProjectHealth =>
  health({
    effective: 'off_track',
    override: {
      value: 'off_track',
      reason: 'Client froze the scope',
      by: { membershipId: 'm1', displayName: 'Omar' },
      at: '2026-12-12T10:00:00.000Z',
    },
  });

beforeEach(() => {
  vi.mocked(setProjectHealthOverrideAction).mockReset();
  vi.mocked(resetProjectHealthOverrideAction).mockReset();
  refresh.mockClear();
});

describe('project health', () => {
  it('shows the calculated value and no note without an override', () => {
    wrap(health());
    expect(screen.getByTestId('project-health')).toHaveTextContent('At risk');
    expect(screen.queryByTestId('health-override-note')).toBeNull();
  });

  it('hides the override button without permission', () => {
    wrap(health({ canOverride: false }));
    expect(screen.queryByTestId('health-override')).toBeNull();
  });

  it('shows who overrode it, when and why', () => {
    wrap(overridden());
    const note = screen.getByTestId('health-override-note');
    expect(note).toHaveTextContent('Client froze the scope');
    expect(note).toHaveTextContent('Omar');
    expect(note).toHaveTextContent('calculated “At risk” replaced by “Off track”');
    expect(screen.getByTestId('project-health')).toHaveTextContent('Off track');
  });

  it('will not save an override without a reason', async () => {
    const user = userEvent.setup();
    wrap(health());
    await user.click(screen.getByTestId('health-override'));
    await user.click(await screen.findByTestId('health-off_track'));
    const save = screen.getByRole('button', { name: en.projectHealth.save });
    expect(save).toBeDisabled();
    await user.type(screen.getByTestId('health-reason'), '   ');
    expect(save).toBeDisabled();
    await user.type(screen.getByTestId('health-reason'), 'Vendor delayed');
    expect(save).toBeEnabled();
  });

  it('sends the value, the reason and the version it was read at', async () => {
    vi.mocked(setProjectHealthOverrideAction).mockResolvedValue({ ok: true, data: overridden() });
    const user = userEvent.setup();
    wrap(health());
    await user.click(screen.getByTestId('health-override'));
    expect(
      await screen.findByText(en.projectHealth.reasons.overdue_milestones),
    ).toBeInTheDocument();
    await user.click(screen.getByTestId('health-off_track'));
    await user.type(screen.getByTestId('health-reason'), ' Vendor delayed ');
    await user.click(screen.getByRole('button', { name: en.projectHealth.save }));
    await waitFor(() => expect(setProjectHealthOverrideAction).toHaveBeenCalled());
    expect(setProjectHealthOverrideAction).toHaveBeenCalledWith('p1', {
      value: 'off_track',
      reason: 'Vendor delayed',
      expectedVersion: 4,
    });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('picking the calculated value resets the override', async () => {
    vi.mocked(resetProjectHealthOverrideAction).mockResolvedValue({ ok: true, data: health() });
    const user = userEvent.setup();
    wrap(overridden());
    await user.click(screen.getByTestId('health-override'));
    await user.click(await screen.findByTestId('health-calculated'));
    await user.click(screen.getByRole('button', { name: en.projectHealth.save }));
    await waitFor(() => expect(resetProjectHealthOverrideAction).toHaveBeenCalledWith('p1', 4));
  });

  it('shows a stale version as a message inside the dialog', async () => {
    vi.mocked(setProjectHealthOverrideAction).mockResolvedValue({
      ok: false,
      error: { code: 'STALE_VERSION', status: 409, message: 'x' },
    });
    const user = userEvent.setup();
    wrap(health());
    await user.click(screen.getByTestId('health-override'));
    await user.click(await screen.findByTestId('health-at_risk'));
    await user.type(screen.getByTestId('health-reason'), 'x');
    await user.click(screen.getByRole('button', { name: en.projectHealth.save }));
    expect(await screen.findByText(en.projectHealth.stale)).toBeInTheDocument();
  });

  it('resets from the note after a confirmation', async () => {
    vi.mocked(resetProjectHealthOverrideAction).mockResolvedValue({ ok: true, data: health() });
    const user = userEvent.setup();
    wrap(overridden());
    await user.click(screen.getByTestId('health-reset'));
    expect(resetProjectHealthOverrideAction).not.toHaveBeenCalled();
    const buttons = await screen.findAllByRole('button', { name: en.projectHealth.reset });
    await user.click(buttons[buttons.length - 1]!);
    await waitFor(() => expect(resetProjectHealthOverrideAction).toHaveBeenCalledWith('p1', 4));
  });

  it('renders in Arabic', () => {
    wrap(overridden(), 'ar');
    expect(screen.getByTestId('project-health')).toHaveTextContent(
      ar.projectHealth.value.off_track,
    );
  });
});
