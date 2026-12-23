// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import en from '../../../messages/en.json';
import type { ProjectMember } from '../../lib/api/projects';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
vi.mock('../../app/(shell)/projects/actions', () => ({
  addProjectMemberAction: vi.fn(),
  removeProjectMemberAction: vi.fn(),
  updateProjectMemberAction: vi.fn(),
}));

import {
  removeProjectMemberAction,
  updateProjectMemberAction,
} from '../../app/(shell)/projects/actions';
import { ProjectTeam } from './project-team';

const person = (id: string, name: string, over: Partial<ProjectMember> = {}): ProjectMember => ({
  membershipId: id,
  userId: `u-${id}`,
  displayName: name,
  email: `${id}@example.test`,
  role: 'contributor',
  addedAt: '2026-12-01T09:00:00.000Z',
  isOwner: false,
  ...over,
});
const members = [person('m1', 'Omar', { role: 'manager', isOwner: true }), person('m2', 'Sara')];

const show = (canManage = true) =>
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ToastProvider>
        <ConfirmProvider>
          <ProjectTeam projectId="p1" members={members} canManage={canManage} candidates={[]} />
        </ConfirmProvider>
      </ToastProvider>
    </NextIntlClientProvider>,
  );

const pick = async (role: string) => {
  await userEvent.click(screen.getByTestId('member-role-m2'));
  await userEvent.click(await screen.findByRole('option', { name: role }));
};

describe('ProjectTeam', () => {
  beforeEach(() => vi.clearAllMocks());

  it('lists each person once; the owner has no controls', () => {
    show();
    expect(screen.getAllByText('Sara')).toHaveLength(1);
    const owner = within(screen.getByTestId('member-m1'));
    expect(owner.getByText('Owner')).toBeTruthy();
    expect(owner.queryByRole('button')).toBeNull();
  });

  it('changes a role in place', async () => {
    vi.mocked(updateProjectMemberAction).mockResolvedValue({
      ok: true,
      data: { ...members[1]!, role: 'reviewer' },
    });
    show();
    await pick('Reviewer');
    expect(updateProjectMemberAction).toHaveBeenCalledWith('p1', 'm2', 'reviewer');
    expect(await screen.findByText('Sara is now Reviewer')).toBeTruthy();
    expect(screen.getByTestId('member-role-m2').textContent).toContain('Reviewer');
    expect(refresh).toHaveBeenCalled();
  });

  it('puts the old role back when the change is refused', async () => {
    vi.mocked(updateProjectMemberAction).mockResolvedValue({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'no', status: 403 },
    } as Awaited<ReturnType<typeof updateProjectMemberAction>>);
    show();
    await pick('Manager');
    expect(await screen.findByText("You may not change this project's team.")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByTestId('member-role-m2').textContent).toContain('Contributor'),
    );
    expect(refresh).not.toHaveBeenCalled();
  });

  it('asks before removing someone', async () => {
    vi.mocked(removeProjectMemberAction).mockResolvedValue({ ok: true, data: undefined });
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Remove Sara from the team' }));
    expect(removeProjectMemberAction).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(removeProjectMemberAction).toHaveBeenCalledWith('p1', 'm2'));
  });

  it('is read-only for everyone else', () => {
    show(false);
    expect(screen.getByText('Contributor')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByTestId('project-team-manager')).toBeNull();
  });
});
