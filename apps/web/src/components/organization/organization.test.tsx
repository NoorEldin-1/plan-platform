// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import en from '../../../messages/en.json';
import type { Member, Role } from '../../lib/api/org';
import { SessionProvider } from '../../lib/session-context';
import type { Session } from '../../lib/session-model';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/organization/members',
}));
vi.mock('../../app/(shell)/organization/actions', () => ({
  suspendMemberAction: vi.fn(async () => ({ ok: true, data: {} })),
  reactivateMemberAction: vi.fn(),
  removeMemberAction: vi.fn(async () => ({ ok: true, data: undefined })),
  transferOwnershipAction: vi.fn(),
  createGrantAction: vi.fn(),
  listGrantsAction: vi.fn(async () => ({ ok: true, data: [] })),
  revokeGrantAction: vi.fn(),
}));

import { removeMemberAction } from '../../app/(shell)/organization/actions';
import { MembersView } from './members-view';

const session = (permissions: string[]): Session => ({
  mock: true,
  user: { id: 'u-me', name: 'Me', email: 'me@x.test', title: '', initials: 'ME', color: '#000' },
  organization: {
    id: 'o',
    name: 'Org',
    initials: 'O',
    color: '#000',
    members: 2,
    status: 'active',
    roleLabel: 'Owner',
  },
  organizations: [],
  role: 'owner',
  roleLabel: 'Owner',
  roles: [],
  permissions,
  featureFlags: ['automation', 'ai'],
});

const member = (over: Partial<Member>): Member => ({
  id: 'm1',
  userId: 'u1',
  email: 'sara@x.test',
  displayName: 'Sara Ibrahim',
  status: 'active',
  departmentId: null,
  departmentName: null,
  roles: [
    {
      grantId: 'g1',
      roleId: 'r1',
      key: 'employee',
      name: 'Employee',
      scopeType: 'organization',
      scopeId: null,
    },
  ],
  createdAt: '',
  updatedAt: '',
  ...over,
});

const wrap = (permissions: string[], ui: ReactNode) =>
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <SessionProvider session={session(permissions)}>
        <ToastProvider>
          <ConfirmProvider labels={{ typePrompt: (w) => `Type ${w} to confirm` }}>
            {ui}
          </ConfirmProvider>
        </ToastProvider>
      </SessionProvider>
    </NextIntlClientProvider>,
  );

const props = {
  members: [
    member({}),
    member({ id: 'm2', userId: 'u-me', displayName: 'Me Myself', email: 'me@x.test' }),
  ],
  nextCursor: null,
  filters: { q: '', status: '', departmentId: '', cursor: '' },
  departments: [],
  roles: [] as Role[],
  candidates: [],
  activeCount: 2,
  suspendedCount: 0,
  currentUserId: 'u-me',
};

describe('MembersView', () => {
  it('shows translated roles, status and a You tag', () => {
    wrap(['member.read'], <MembersView {...props} />);
    expect(screen.getByText('Sara Ibrahim')).toBeInTheDocument();
    expect(screen.getAllByText('Employee').length).toBeGreaterThan(0);
    expect(screen.getByText('You')).toBeInTheDocument();
  });

  it('offers no row actions without permissions', () => {
    wrap(['member.read'], <MembersView {...props} />);
    expect(screen.queryByRole('button', { name: /Actions for/ })).toBeNull();
  });

  it('offers Manage roles to owners only, not to whoever can grant inside a project', async () => {
    const first = wrap(['member.read', 'role.grant'], <MembersView {...props} />);
    expect(screen.queryByRole('button', { name: /Actions for/ })).toBeNull();
    first.unmount();
    wrap(['member.read', 'role.grant', 'org.transfer_ownership'], <MembersView {...props} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Actions for Sara Ibrahim' }));
    expect(await screen.findByRole('menuitem', { name: 'Manage roles' })).toBeInTheDocument();
  });

  it('names a role on projects as such, once with a count', () => {
    const on = (n: number) => ({
      grantId: `g${n}`,
      roleId: 'pm',
      key: 'project_manager',
      name: 'Project Manager',
      scopeType: 'project' as const,
      scopeId: `p${n}`,
    });
    wrap(['member.read'], <MembersView {...props} members={[member({ roles: [on(1), on(2)] })]} />);
    expect(screen.getByText('Project × 2')).toBeInTheDocument();
  });

  it('disables ownership transfer for non-owners', () => {
    wrap(['member.read'], <MembersView {...props} />);
    expect(screen.getByRole('button', { name: 'Transfer ownership' })).toBeDisabled();
  });

  it('never offers suspend/remove on yourself, and removal needs the typed word', async () => {
    const user = userEvent.setup();
    wrap(['member.read', 'member.suspend'], <MembersView {...props} />);
    expect(screen.getAllByRole('button', { name: /Actions for/ })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Actions for Sara Ibrahim' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Remove from organization' }));
    const confirm = await screen.findByRole('button', { name: 'Remove from organization' });
    expect(confirm).toBeDisabled();
    expect(screen.getByText(/Projects they own move to the organization owner/)).toBeVisible();
    await user.type(screen.getByLabelText('Type REMOVE to confirm'), 'REMOVE');
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(removeMemberAction).toHaveBeenCalledWith('m1'));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('shows the empty state when nothing matches', () => {
    wrap(
      ['member.read'],
      <MembersView {...props} members={[]} filters={{ ...props.filters, q: 'zzz' }} />,
    );
    expect(screen.getByText('No members match')).toBeInTheDocument();
  });
});
