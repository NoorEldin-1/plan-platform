// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@plan/ui';
import en from '../../../messages/en.json';
import type { TimesheetEntry, TimesheetView } from '../../lib/api/timesheets';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../../app/(shell)/me/timesheets/actions', () => ({
  reopenTimesheetAction: vi.fn(),
  submitTimesheetAction: vi.fn(),
  withdrawTimesheetAction: vi.fn(),
}));

import { TimesheetPanel } from './timesheet-panel';

const entry: TimesheetEntry = {
  id: 'e1',
  projectId: 'p1',
  projectCode: 'WEB',
  projectTitle: 'Web',
  taskId: null,
  taskCode: null,
  workDate: '2026-12-08',
  durationMinutes: 60,
  note: null,
};

const view = (entries: TimesheetEntry[]): TimesheetView => ({
  timesheet: {
    id: null,
    member: { membershipId: 'm1', displayName: 'Me' },
    periodStart: '2026-12-07',
    periodEnd: '2026-12-13',
    status: 'open',
    revision: 0,
    version: 1,
    totalMinutes: entries.length * 60,
    entryCount: entries.length,
    submittedAt: null,
    decidedAt: null,
    decidedBy: null,
    approvalRequestId: null,
    locked: false,
  },
  navigation: { kind: 'weekly', prev: '2026-12-01', next: '2026-12-14' },
  entries,
  partial: false,
  actions: { submit: true, withdraw: false, reopen: false },
  events: [],
});

function renderPanel(entries: TimesheetEntry[]) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ToastProvider>
        <TimesheetPanel
          view={view(entries)}
          mode="own"
          prevHref={null}
          nextHref={null}
          reviewHref={null}
          canSubmit
        />
      </ToastProvider>
    </NextIntlClientProvider>,
  );
}

describe('TimesheetPanel submit button', () => {
  it('is disabled with a linked explanation when the week has no entries', () => {
    renderPanel([]);
    const button = screen.getByTestId('timesheet-submit') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const hint = screen.getByTestId('timesheet-submit-hint');
    expect(hint.textContent).toContain('Log at least one time entry');
    expect(button.getAttribute('aria-describedby')).toBe(hint.id);
  });

  it('is enabled without the hint once there is an entry', () => {
    renderPanel([entry]);
    expect((screen.getByTestId('timesheet-submit') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId('timesheet-submit-hint')).toBeNull();
  });
});
