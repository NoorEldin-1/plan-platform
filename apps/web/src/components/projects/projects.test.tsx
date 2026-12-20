// @vitest-environment jsdom
import { pickDate, pickValue } from '../../test/controls';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import en from '../../../messages/en.json';
import type { Project, ProjectDetail } from '../../lib/api/projects';

const refresh = vi.fn();
const replace = vi.fn();
const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, replace, push }),
  usePathname: () => '/projects',
}));
vi.mock('../../app/(shell)/projects/[id]/health-actions', () => ({
  setProjectHealthOverrideAction: vi.fn(),
  resetProjectHealthOverrideAction: vi.fn(),
}));
vi.mock('../../app/(shell)/projects/actions', () => ({
  transitionProjectAction: vi.fn(async () => ({ ok: true, data: {} })),
  setMilestoneStatusAction: vi.fn(async () => ({ ok: true, data: {} })),
  setDeliverableStatusAction: vi.fn(async () => ({ ok: true, data: {} })),
  createProjectAction: vi.fn(async () => ({
    ok: false,
    error: { status: 409, code: 'PROJECT_CODE_TAKEN', message: 'x' },
  })),
}));

import {
  createProjectAction,
  setMilestoneStatusAction,
  transitionProjectAction,
} from '../../app/(shell)/projects/actions';
import { ProjectOverview } from './project-overview';
import { ProjectWizard } from './project-wizard';
import { ProjectsView } from './projects-view';

const wrap = (ui: ReactNode) =>
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ToastProvider>
        <ConfirmProvider>{ui}</ConfirmProvider>
      </ToastProvider>
    </NextIntlClientProvider>,
  );

const owner = { membershipId: 'm1', userId: 'u1', displayName: 'Omar Nasser', email: 'o@x.test' };
const project = (over: Partial<Project> = {}): Project => ({
  id: 'p1',
  code: 'WEB',
  title: 'Website redesign',
  titleAr: null,
  status: 'active',
  visibility: 'members',
  readOnly: false,
  version: 3,
  owner,
  workspaceId: null,
  departmentId: null,
  clientReference: null,
  objective: null,
  scope: null,
  startDate: '2026-12-01',
  targetDate: '2027-03-31',
  budget: null,
  currency: null,
  createdFromTemplate: null,
  memberCount: 2,
  capabilities: { update: true, archive: true, deliver: true, manageMembers: true },
  transitions: ['on_hold', 'archived'],
  archivedAt: null,
  createdAt: '',
  updatedAt: '',
  ...over,
});
const detail = (over: Partial<ProjectDetail> = {}): ProjectDetail => ({
  ...project(),
  members: [{ ...owner, role: 'manager', isOwner: true, addedAt: '' }],
  phases: [],
  milestones: [
    {
      id: 'ms1',
      name: 'Design approved',
      nameAr: null,
      phaseId: null,
      dueDate: '2026-12-05',
      status: 'open',
      overdue: true,
      achievedAt: null,
    },
  ],
  deliverables: [],
  summary: {
    milestonesTotal: 1,
    milestonesAchieved: 0,
    milestonesOverdue: 1,
    deliverablesRequired: 2,
    deliverablesRequiredDone: 1,
  },
  progress: { completed: 0, eligible: 0, ratio: null },
  procedure: null,
  deliveryBlockers: [{ code: 'REQUIRED_DELIVERABLES_OUTSTANDING', count: 1 }],
  ...over,
});

const filters = { q: '', status: '', ownerMembershipId: '', departmentId: '', cursor: '' };

describe('ProjectsView', () => {
  it('lists projects, marks archived ones read-only and offers restore', async () => {
    const user = userEvent.setup();
    wrap(
      <ProjectsView
        projects={[
          project(),
          project({
            id: 'p2',
            code: 'OLD',
            title: 'Legacy',
            status: 'archived',
            readOnly: true,
            transitions: ['active'],
          }),
        ]}
        nextCursor={null}
        filters={{ ...filters, status: 'all' }}
        owners={[]}
        departments={[]}
      />,
    );
    expect(screen.getAllByTestId('project-row')).toHaveLength(2);
    expect(screen.getByText('Read-only')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Actions: Legacy' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Restore' }));
    await user.click(await screen.findByRole('button', { name: 'Restore' }));
    await waitFor(() =>
      expect(transitionProjectAction).toHaveBeenCalledWith('p2', {
        to: 'active',
        expectedVersion: 3,
      }),
    );
  });

  it('shows the empty states and puts filters in the URL', async () => {
    wrap(
      <ProjectsView
        projects={[]}
        nextCursor={null}
        filters={{ ...filters, q: 'zzz' }}
        owners={[]}
        departments={[]}
      />,
    );
    expect(screen.getByText('No projects match')).toBeInTheDocument();
    await pickValue(screen.getByLabelText('Status'), 'draft');
    expect(replace).toHaveBeenCalledWith('/projects?q=zzz&status=draft');
  });
});

describe('ProjectOverview', () => {
  it('toggles a milestone and shows the delivery gate', async () => {
    const user = userEvent.setup();
    wrap(<ProjectOverview project={detail()} departmentName={null} canViewBudget />);
    expect(screen.getByTestId('kpi-progress')).toHaveTextContent('—');
    expect(screen.getByTestId('delivery-gate')).toHaveTextContent(
      '1 required deliverable is still open.',
    );
    await user.click(screen.getByRole('checkbox', { name: 'Mark Design approved achieved' }));
    expect(setMilestoneStatusAction).toHaveBeenCalledWith('p1', 'ms1', 'achieved');
  });

  it('is read-only when archived: banner, disabled toggles, restore only', () => {
    wrap(
      <ProjectOverview
        project={detail({ status: 'archived', readOnly: true, transitions: ['active'] })}
        departmentName={null}
        canViewBudget
      />,
    );
    expect(screen.getByTestId('readonly-banner')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Design approved/ })).toBeDisabled();
    expect(screen.getByTestId('transition-active')).toHaveTextContent('Restore');
  });
});

describe('ProjectOverview budget link', () => {
  it('offers the budget tab only with budget or report access', () => {
    const { unmount } = wrap(
      <ProjectOverview project={detail()} departmentName={null} canViewBudget />,
    );
    expect(screen.getByTestId('open-budget')).toBeInTheDocument();
    unmount();
    wrap(<ProjectOverview project={detail()} departmentName={null} canViewBudget={false} />);
    expect(screen.queryByTestId('open-budget')).not.toBeInTheDocument();
    expect(screen.getByTestId('open-risks')).toBeInTheDocument();
  });
});

describe('ProjectWizard', () => {
  const members = [
    { id: 'm1', userId: 'u1', displayName: 'Omar Nasser', email: 'o@x.test' },
  ] as never;

  it('blocks the details step until it is valid, then creates and reports a taken code', async () => {
    const user = userEvent.setup();
    wrap(<ProjectWizard templates={[]} members={members} departments={[]} currentUserId="u1" />);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByText('Enter a project name.')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Project name/), 'Site');
    await user.type(screen.getByLabelText(/Project code/), 'site');
    await pickDate(screen.getByLabelText(/Start date/), '2026-12-14');
    await pickDate(screen.getByLabelText(/Target date/), '2027-01-14');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByTestId('review')).toHaveTextContent('SITE');
    await user.click(screen.getByRole('button', { name: 'Create project' }));
    await waitFor(() => expect(createProjectAction).toHaveBeenCalled());
    expect(createProjectAction).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'SITE', ownerMembershipId: 'm1', title: 'Site' }),
    );
    expect(
      await screen.findByText('That project code is already used. Choose another.'),
    ).toBeInTheDocument();
  });

  it('an organization-defined template (no key) can be chosen and is sent by id', async () => {
    const user = userEvent.setup();
    const custom = {
      id: 'tpl-1',
      key: null,
      builtin: false,
      name: 'Agency onboarding',
      nameAr: null,
      description: null,
      definition: {
        phases: [{ name: 'Kick-off' }],
        milestones: [],
        deliverables: [],
      },
      createdAt: null,
    } as never;
    wrap(
      <ProjectWizard templates={[custom]} members={members} departments={[]} currentUserId="u1" />,
    );
    const option = screen.getByRole('radio', { name: /Agency onboarding/ });
    expect(option).toBeEnabled();
    await user.click(option);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(screen.getByLabelText(/Project name/), 'Onboard');
    await user.type(screen.getByLabelText(/Project code/), 'onb');
    await pickDate(screen.getByLabelText(/Start date/), '2026-12-14');
    await pickDate(screen.getByLabelText(/Target date/), '2027-01-14');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Create project' }));
    await waitFor(() => expect(createProjectAction).toHaveBeenCalled());
    expect(vi.mocked(createProjectAction).mock.calls.at(-1)?.[0]).toMatchObject({
      templateId: 'tpl-1',
    });
    expect(vi.mocked(createProjectAction).mock.calls.at(-1)?.[0]).not.toHaveProperty('templateKey');
  });
});
